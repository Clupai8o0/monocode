// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { Storage } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileEditor } from "./FileEditor";
import { FilePane } from "./FilePane";
import {
  newEditorPane,
  newFileTab,
  type EditorPane,
} from "../../workspace/model/layout";
import { invalidateWatchedFiles } from "../model/fileWatch";
import { HTML_PREVIEW_DELAY } from "../../../fork/html/HtmlPreview";
import { withPreviewBridge } from "../../../fork/html/previewBridge"; // Fork

// Fork: a rebuild can briefly remove the file.
const disk = vi.hoisted(() => ({
  content: "<h1>Original</h1>",
  serial: 0,
  missing: false,
}));
const invoke = vi.hoisted(() =>
  vi.fn(async (command: string) => {
    if (command === "read_text_file") {
      if (disk.missing) {
        throw new Error("File missing");
      }
      return disk.content;
    }
    if (command === "stat_files") return [];
    if (command === "fork_html_preview_create") {
      const id = `preview-${++disk.serial}`;
      return {
        id,
        urlPath: `file-preview/${id}/index.html`,
        localAssets: true,
      };
    }
    if (command === "fork_html_preview_remove") return;
    if (command === "git_diff_files") return { files: [] };
    if (command === "git_file_diff")
      return {
        original: "",
        current: disk.content,
        binary: false,
        tooLarge: false,
      };
    throw new Error(`Unexpected command: ${command}`);
  }),
);
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
  convertFileSrc: (path: string) => `about:blank#${path}`,
}));

describe("HTML editor integration", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", new Storage());
    localStorage.setItem("monocode.fileViewMode", "source");
    disk.content = "<h1>Original</h1>";
    disk.missing = false;
    invoke.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function open(
    path: string,
    options: { showDiff?: boolean; line?: number } = {},
  ) {
    await act(async () =>
      root.render(
        createElement(FileEditor, {
          path,
          cwd: "/repo",
          active: true,
          showDiff: options.showDiff,
          navigation: options.line
            ? { line: options.line, column: 1, token: 1 }
            : null,
          onDirtyChange: () => {},
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
  }

  function selected() {
    return container.querySelector(
      '[aria-label="HTML view"] [aria-selected="true"]',
    )?.textContent;
  }

  async function renderPane(
    pane: EditorPane,
    focused: boolean,
    visible: boolean,
  ) {
    await act(async () =>
      root.render(
        createElement(FilePane, {
          pane,
          focused,
          visible,
          showTabs: false,
          dirtyFileIds: new Set<string>(),
          fileErrorCounts: new Map<string, number>(),
          sessions: [],
          onFocus: () => {},
          onSelectFile: () => {},
          onCloseFile: () => {},
          onCloseOtherFiles: () => {},
          onDirtyChange: () => {},
          onErrorCountChange: () => {},
          onReorderFiles: () => {},
          onOpenFile: () => {},
          onUpdatePlan: () => {},
          onBuildPlan: () => {},
        }),
      ),
    );
    await act(async () => vi.dynamicImportSettled());
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
  }

  it("keeps visible HTML running when focus moves away but pauses hidden tabs", async () => {
    const first = newFileTab("/repo/visible.html", "/repo");
    const second = newFileTab("/repo/another.html", "/repo");
    const pane = { ...newEditorPane(first), files: [first, second] };
    await renderPane(pane, true, true);
    const frame = container.querySelector(
      'iframe[title="HTML preview: visible.html"]',
    );
    expect(frame).not.toBeNull();
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    const allocations = invoke.mock.calls.filter(
      ([command]) => command === "fork_html_preview_create",
    ).length;

    await renderPane(pane, false, true);
    expect(
      container.querySelector('iframe[title="HTML preview: visible.html"]'),
    ).toBe(frame);
    expect(
      invoke.mock.calls.filter(
        ([command]) => command === "fork_html_preview_create",
      ),
    ).toHaveLength(allocations);

    await renderPane(pane, false, false);
    expect(container.querySelector("iframe")).toBeNull();
    await renderPane({ ...pane, activeFileId: second.id }, false, true);
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(
      container.querySelector('iframe[title="HTML preview: another.html"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('iframe[title="HTML preview: visible.html"]'),
    ).toBeNull();
  });

  it("opens HTML in Preview even when other text previews last used source", async () => {
    await open("/repo/design.html");
    expect(selected()).toBe("Preview");
    expect(container.querySelector("iframe")).not.toBeNull();
    expect(localStorage.getItem("monocode.fileViewMode")).toBe("source");
  });

  it("keeps line links and review tabs in Code", async () => {
    await open("/repo/line.htm", { line: 1 });
    expect(selected()).toBe("Code");
    expect(container.querySelector("iframe")).toBeNull();
    await open("/repo/review.html", { showDiff: true });
    expect(selected()).toBe("Code");
  });

  it("reloads the rendered page when an agent changes the file", async () => {
    const path = "/repo/reloaded.html";
    await open(path);
    disk.content = "<h1>Agent changed this</h1>";
    await act(async () => invalidateWatchedFiles([path]));
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", {
      source: withPreviewBridge(disk.content),
      path,
      cwd: "/repo",
    });
  });

  // Fork: recover on a disk change, even after an unsuccessful read.
  it("recovers from a failed open and a failed re-read without looping", async () => {
    const path = "/repo/rebuilt.html";
    disk.missing = true;
    await open(path);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(container.textContent).toContain("File missing");
    expect(
      invoke.mock.calls.filter(([command]) => command === "read_text_file"),
    ).toHaveLength(2);

    async function changed() {
      await act(async () => {
        invalidateWatchedFiles([path]);
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
    }

    disk.missing = false;
    await changed();
    expect(container.querySelector("iframe")).not.toBeNull();
    disk.missing = true;
    await changed();
    expect(container.textContent).toContain("File missing");
    disk.missing = false;
    disk.content = "<h1>Rebuilt</h1>";
    await changed();
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", {
      source: withPreviewBridge(disk.content),
      path,
      cwd: "/repo",
    });
  });

  async function reloadPreview() {
    const reload = container.querySelector<HTMLButtonElement>(
      '[aria-label="Reload HTML preview"]',
    )!;
    await act(async () => reload.click());
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
  }

  it("re-reads the file on manual reload without a watcher event", async () => {
    const path = "/repo/manual.html";
    await open(path);
    disk.content = "<h1>New on disk</h1>";
    await reloadPreview();
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", {
      source: withPreviewBridge(disk.content),
      path,
      cwd: "/repo",
    });
  });

  it("updates the preview from unsaved edits while Split is open", async () => {
    await open("/repo/live.html");
    const split = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Split",
    )!;
    await act(async () => split.click());
    const view = EditorView.findFromDOM(
      container.querySelector<HTMLElement>(".cm-editor")!,
    )!;
    await act(async () =>
      view.dispatch({
        changes: {
          from: 0,
          to: view.state.doc.length,
          insert: "<h1>Live edit</h1>",
        },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
    expect(selected()).toBe("Split");
    const draft = {
      source: withPreviewBridge("<h1>Live edit</h1>"),
      path: "/repo/live.html",
      cwd: "/repo",
    };
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", draft);

    // Fork: a preview reload must keep the unsaved document in both panes.
    disk.content = "<h1>Changed on disk</h1>";
    invoke.mockClear();
    await reloadPreview();
    expect(invoke).toHaveBeenCalledWith("read_text_file", { path: draft.path });
    expect(view.state.doc.toString()).toBe("<h1>Live edit</h1>");
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", draft);
  });
});
