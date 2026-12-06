// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { Storage } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_EDITOR_AUTOSAVE_DELAY_MS, FileEditor } from "./FileEditor";
import { saveAutosave } from "../../settings/model/settings";
import { invalidateWatchedFiles } from "../model/fileWatch";

const disk = vi.hoisted(() => ({ content: "" }));
const written = vi.hoisted(() => ({ content: null as string | null }));
const formatText = vi.hoisted(() => vi.fn(async () => null));
const invoke = vi.hoisted(() =>
  vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === "read_text_file") return disk.content;
    if (command === "write_text_file") {
      written.content = args?.content as string;
      return null;
    }
    if (command === "stat_files") return [];
    throw new Error(`Unexpected command: ${command}`);
  }),
);
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: (await import("../testing/versionedFiles")).withVersionedFiles(invoke),
}));
vi.mock("../../../shared/lib/format", () => ({ formatText }));
const defaultInvoke = invoke.getMockImplementation()!;

describe("file editor line endings", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    // CodeMirror schedules timers while mounting. Keep those callbacks on the
    // same clock as the autosave debounce instead of switching clocks afterward.
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", new Storage());
    invoke.mockClear();
    formatText.mockReset();
    formatText.mockResolvedValue(null);
    written.content = null;
    saveAutosave(true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderEditor(path: string) {
    // Keep the same FileEditor instance so its save queue survives the switch.
    await act(async () =>
      root.render(
        createElement(FileEditor, {
          path,
          cwd: "/repo",
          active: true,
          onDirtyChange: () => {},
        }),
      ),
    );
    await act(async () =>
      vi.waitFor(() =>
        expect(container.querySelector(".cm-editor")).not.toBeNull(),
      ),
    );
    return EditorView.findFromDOM(
      container.querySelector<HTMLElement>(".cm-editor")!,
    )!;
  }

  it("saves a CRLF file back with CRLF line endings", async () => {
    disk.content = "alpha\r\nbeta\r\n";

    const view = await renderEditor("/repo/notes.txt");
    // The document itself is LF-only.
    expect(view.state.doc.toString()).toBe("alpha\nbeta\n");

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "intro\n" } });
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
      );
    });

    await act(async () =>
      vi.waitFor(() =>
        expect(written.content).toBe("intro\r\nalpha\r\nbeta\r\n"),
      ),
    );
    expect(invoke).toHaveBeenCalledWith("write_text_file", {
      path: "/repo/notes.txt",
      content: "intro\r\nalpha\r\nbeta\r\n",
    });
  });

  it("automatically saves after typing stops", async () => {
    disk.content = "alpha\n";
    const view = await renderEditor("/repo/notes.txt");

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "first " } });
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS - 1);
    });
    expect(written.content).toBeNull();

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "second " } });
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS - 1);
    });
    expect(written.content).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() =>
        expect(written.content).toBe("second first alpha\n"),
      );
    });
  });

  it("keeps changes dirty when autosave is disabled", async () => {
    disk.content = "alpha\n";
    saveAutosave(false);
    const view = await renderEditor("/repo/notes.txt");

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "changed " } });
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS);
    });

    expect(written.content).toBeNull();
  });

  it("does not autosave over an external file change", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const view = await renderEditor(path);

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "local " } });
      disk.content = "external\n";
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS);
    });

    expect(written.content).toBeNull();
    expect(view.state.doc.toString()).toBe("local alpha\n");
  });

  it("does not autosave an external change detected during formatting", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.ts";
    let finishFormatting!: (value: {
      formatted: string;
      cursorOffset: number;
    }) => void;
    formatText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFormatting = resolve;
        }),
    );
    const view = await renderEditor(path);

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "local " } });
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS);
      await vi.waitFor(() => expect(formatText).toHaveBeenCalledOnce());
    });

    await act(async () => {
      disk.content = "external\n";
      invalidateWatchedFiles([path]);
      finishFormatting({ formatted: "local alpha\n", cursorOffset: 6 });
      await Promise.resolve();
    });

    expect(written.content).toBeNull();
    expect(view.state.doc.toString()).toBe("local alpha\n");
  });

  it("restores a pending autosave after a manual save fails", async () => {
    disk.content = "alpha\n";
    let writeAttempts = 0;
    invoke.mockImplementation(async (command, args) => {
      if (command === "write_text_file" && ++writeAttempts === 1) {
        throw new Error("disk unavailable");
      }
      return defaultInvoke(command, args);
    });
    const view = await renderEditor("/repo/notes.txt");

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "changed " } });
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
      );
      await Promise.resolve();
    });
    expect(writeAttempts).toBe(1);

    // The failed write passes through the save queue before its catch handler
    // restores the autosave timer. Wait for that failure to settle first.
    await act(async () => {
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "Save failed: disk unavailable",
        ),
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS);
      await vi.waitFor(() => expect(writeAttempts).toBe(2));
    });
    expect(written.content).toBe("changed alpha\n");
  });

  function pressSave(view: EditorView) {
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
    );
  }

  function currentView() {
    return EditorView.findFromDOM(
      container.querySelector<HTMLElement>(".cm-editor")!,
    )!;
  }

  function bar() {
    return container.querySelector<HTMLElement>("[data-disk-change-bar]");
  }

  it("refuses Cmd+S over a disk change and shows the bar instead", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const view = await renderEditor(path);

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "local " } });
      disk.content = "external\n";
      pressSave(view);
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () => vi.waitFor(() => expect(bar()).not.toBeNull()));

    expect(written.content).toBeNull();
    expect(bar()!.textContent).toContain("changed on disk");
    expect(view.state.doc.toString()).toBe("local alpha\n");

    // Autosave stays paused while the bar shows.
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "more " } });
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS * 3);
    });
    expect(written.content).toBeNull();
  });

  it("shows the bar when the watcher sees a change under unsaved edits", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const view = await renderEditor(path);

    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "local " } });
      disk.content = "external\n";
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => vi.waitFor(() => expect(bar()).not.toBeNull()));
    expect(view.state.doc.toString()).toBe("local alpha\n");
  });

  it("Keep mine writes the editor text over the disk copy", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const view = await renderEditor(path);
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "local " } });
      disk.content = "external\n";
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => vi.waitFor(() => expect(bar()).not.toBeNull()));

    await act(async () => {
      bar()!.querySelector<HTMLButtonElement>("[data-action='keep-mine']")!.click();
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () =>
      vi.waitFor(() => expect(written.content).toBe("local alpha\n")),
    );
    await act(async () => vi.waitFor(() => expect(bar()).toBeNull()));
  });

  it("Reload drops the edits and shows the disk copy", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const view = await renderEditor(path);
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "local " } });
      disk.content = "external\n";
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => vi.waitFor(() => expect(bar()).not.toBeNull()));

    await act(async () => {
      bar()!.querySelector<HTMLButtonElement>("[data-action='reload']")!.click();
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () =>
      vi.waitFor(() => expect(view.state.doc.toString()).toBe("external\n")),
    );
    expect(bar()).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_EDITOR_AUTOSAVE_DELAY_MS * 2);
    });
    expect(written.content).toBeNull();
  });

  it("reloads a clean editor quietly, with no bar", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const view = await renderEditor(path);
    await act(async () => {
      disk.content = "external\n";
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () =>
      vi.waitFor(() => expect(view.state.doc.toString()).toBe("external\n")),
    );
    expect(bar()).toBeNull();
  });

  it("does not show the bar for its own save", async () => {
    disk.content = "alpha\n";
    invoke.mockImplementation(async (command, args) => {
      if (command === "write_text_file") disk.content = args!.content as string;
      return defaultInvoke(command, args);
    });
    try {
      const path = "/repo/notes.txt";
      const view = await renderEditor(path);
      await act(async () => {
        view.dispatch({ changes: { from: 0, insert: "local " } });
        pressSave(view);
        await vi.advanceTimersByTimeAsync(50);
      });
      await act(async () =>
        vi.waitFor(() => expect(disk.content).toBe("local alpha\n")),
      );
      await act(async () => {
        invalidateWatchedFiles([path]);
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(bar()).toBeNull();
      expect(view.state.doc.toString()).toBe("local alpha\n");
    } finally {
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("marks the edits saved when the disk copy already matches them", async () => {
    disk.content = "alpha\n";
    const path = "/repo/notes.txt";
    const dirty: boolean[] = [];
    await act(async () =>
      root.render(
        createElement(FileEditor, {
          path,
          cwd: "/repo",
          active: true,
          onDirtyChange: (_path: string, value: boolean) => dirty.push(value),
        }),
      ),
    );
    await act(async () =>
      vi.waitFor(() =>
        expect(container.querySelector(".cm-editor")).not.toBeNull(),
      ),
    );
    const view = EditorView.findFromDOM(
      container.querySelector<HTMLElement>(".cm-editor")!,
    )!;
    await act(async () => {
      view.dispatch({ changes: { from: 0, insert: "same " } });
      disk.content = "same alpha\n";
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => vi.waitFor(() => expect(dirty.at(-1)).toBe(false)));
    expect(bar()).toBeNull();
  });

  it("preserves queued save line endings after switching files", async () => {
    let releaseFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const writes: Record<string, unknown>[] = [];
    // Per-file disk, so the queued save's version check reads its own file.
    const files = new Map<string, string>();
    invoke.mockImplementation(async (command, args) => {
      if (command === "read_text_file") {
        return files.get(args!.path as string) ?? disk.content;
      }
      if (command === "write_text_file") {
        writes.push(args!);
        if (writes.length === 1) await firstWrite;
        files.set(args!.path as string, args!.content as string);
      }
      return defaultInvoke(command, args);
    });

    try {
      disk.content = "alpha\r\nbeta\r\n";
      const view = await renderEditor("/repo/crlf.txt");
      await act(async () => {
        view.dispatch({ changes: { from: 0, insert: "first\n" } });
        view.contentDOM.dispatchEvent(
          new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
        );
      });
      expect(writes).toEqual([
        { path: "/repo/crlf.txt", content: "first\r\nalpha\r\nbeta\r\n" },
      ]);

      await act(async () => {
        view.dispatch({ changes: { from: 0, insert: "second\n" } });
        view.contentDOM.dispatchEvent(
          new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
        );
      });
      expect(writes).toHaveLength(1);

      disk.content = "other\nfile\n";
      const nextView = await renderEditor("/repo/lf.txt");
      expect(nextView.state.doc.toString()).toBe(disk.content);

      await act(async () => releaseFirstWrite());
      expect(writes).toEqual([
        { path: "/repo/crlf.txt", content: "first\r\nalpha\r\nbeta\r\n" },
        {
          path: "/repo/crlf.txt",
          content: "second\r\nfirst\r\nalpha\r\nbeta\r\n",
        },
      ]);
    } finally {
      await act(async () => releaseFirstWrite());
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("a queued save still checks the disk when its file is reopened mid-load", async () => {
    let releaseBWrite!: () => void;
    const bWrite = new Promise<void>((resolve) => {
      releaseBWrite = resolve;
    });
    let releaseARead: (() => void) | null = null;
    let holdARead = false;
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") {
        if (path === "/repo/a.txt" && holdARead) {
          await new Promise<void>((resolve) => {
            releaseARead = resolve;
          });
        }
        return files.get(path);
      }
      if (command === "write_text_file") {
        if (path === "/repo/b.txt") await bWrite;
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });
    const save = (view: EditorView) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
      );

    try {
      const bView = await renderEditor("/repo/b.txt");
      await act(async () => {
        bView.dispatch({ changes: { from: 0, insert: "mine " } });
        save(bView);
      });
      const aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "mine " } });
        save(aView);
      });
      files.set("/repo/a.txt", "outside\n");
      await renderEditor("/repo/b.txt");
      holdARead = true;
      await act(async () =>
        root.render(
          createElement(FileEditor, {
            path: "/repo/a.txt",
            cwd: "/repo",
            active: true,
            onDirtyChange: () => {},
          }),
        ),
      );
      await act(async () => {
        releaseBWrite();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(files.get("/repo/a.txt")).toBe("outside\n");
    } finally {
      releaseBWrite();
      (releaseARead as (() => void) | null)?.();
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("a Reload that finishes after a file switch leaves the new file alone", async () => {
    let releaseRead: (() => void) | null = null;
    let holdRead = false;
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") {
        if (path === "/repo/a.txt" && holdRead) {
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
        }
        return files.get(path);
      }
      if (command === "write_text_file") {
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });

    try {
      saveAutosave(false);
      const aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "local " } });
        files.set("/repo/a.txt", "external\n");
        invalidateWatchedFiles(["/repo/a.txt"]);
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () => vi.waitFor(() => expect(bar()).not.toBeNull()));
      holdRead = true;
      await act(async () => {
        bar()!.querySelector<HTMLButtonElement>("[data-action='reload']")!.click();
      });
      holdRead = false;
      const bView = await renderEditor("/repo/b.txt");
      await act(async () => {
        bView.dispatch({ changes: { from: 0, insert: "typed " } });
      });
      await act(async () => {
        (releaseRead as (() => void) | null)?.();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(bView.state.doc.toString()).toBe("typed bee\n");
      expect(bar()).toBeNull();
    } finally {
      (releaseRead as (() => void) | null)?.();
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("a save that lands after its file is reopened shows the saved text", async () => {
    let releaseWrite!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") return files.get(path);
      if (command === "write_text_file") {
        await held;
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });

    try {
      saveAutosave(false);
      const aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "mine " } });
        aView.contentDOM.dispatchEvent(
          new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
        );
      });
      await renderEditor("/repo/b.txt");
      const reopened = await renderEditor("/repo/a.txt");
      expect(reopened.state.doc.toString()).toBe("alpha\n");
      await act(async () => {
        releaseWrite();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(files.get("/repo/a.txt")).toBe("mine alpha\n");
      await act(async () =>
        vi.waitFor(() =>
          expect(currentView().state.doc.toString()).toBe("mine alpha\n"),
        ),
      );
      expect(bar()).toBeNull();
    } finally {
      releaseWrite();
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("a queued save ignores the newer base a finished reopen took", async () => {
    let releaseBWrite!: () => void;
    const bWrite = new Promise<void>((resolve) => {
      releaseBWrite = resolve;
    });
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") return files.get(path);
      if (command === "write_text_file") {
        if (path === "/repo/b.txt") await bWrite;
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });
    const save = (view: EditorView) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
      );

    try {
      saveAutosave(false);
      const bView = await renderEditor("/repo/b.txt");
      await act(async () => {
        bView.dispatch({ changes: { from: 0, insert: "mine " } });
        save(bView);
      });
      const aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "mine " } });
        save(aView);
      });
      files.set("/repo/a.txt", "outside\n");
      await renderEditor("/repo/b.txt");
      const reopened = await renderEditor("/repo/a.txt");
      expect(reopened.state.doc.toString()).toBe("outside\n");
      await act(async () => {
        releaseBWrite();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(files.get("/repo/a.txt")).toBe("outside\n");
    } finally {
      releaseBWrite();
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("an empty file whose save lands mid-reopen still finishes opening", async () => {
    let releaseWrite!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let releaseRead: (() => void) | null = null;
    let holdRead = false;
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") {
        if (path === "/repo/a.txt" && holdRead) {
          holdRead = false;
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
        }
        return files.get(path);
      }
      if (command === "write_text_file") {
        await held;
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });

    try {
      saveAutosave(false);
      const aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, to: aView.state.doc.length, insert: "" } });
        aView.contentDOM.dispatchEvent(
          new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
        );
      });
      await renderEditor("/repo/b.txt");
      holdRead = true;
      await act(async () =>
        root.render(
          createElement(FileEditor, {
            path: "/repo/a.txt",
            cwd: "/repo",
            active: true,
            onDirtyChange: () => {},
          }),
        ),
      );
      await act(async () => {
        releaseWrite();
        await vi.advanceTimersByTimeAsync(50);
      });
      await act(async () => {
        (releaseRead as (() => void) | null)?.();
        await vi.advanceTimersByTimeAsync(50);
      });
      await act(async () =>
        vi.waitFor(() => expect(container.querySelector(".cm-editor")).not.toBeNull()),
      );
      expect(currentView().state.doc.toString()).toBe("");
    } finally {
      releaseWrite();
      (releaseRead as (() => void) | null)?.();
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("a queued save does not trust an older save once the disk moved on", async () => {
    let holdB = false;
    let releaseBWrite!: () => void;
    const bWrite = new Promise<void>((resolve) => {
      releaseBWrite = resolve;
    });
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") return files.get(path);
      if (command === "write_text_file") {
        if (path === "/repo/b.txt" && holdB) await bWrite;
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });
    const save = (view: EditorView) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
      );

    try {
      saveAutosave(false);
      let aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "mine " } });
        save(aView);
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(files.get("/repo/a.txt")).toBe("mine alpha\n");
      await act(async () => {
        files.set("/repo/a.txt", "second\n");
        invalidateWatchedFiles(["/repo/a.txt"]);
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () =>
        vi.waitFor(() => expect(currentView().state.doc.toString()).toBe("second\n")),
      );
      holdB = true;
      const bView = await renderEditor("/repo/b.txt");
      await act(async () => {
        bView.dispatch({ changes: { from: 0, insert: "b " } });
        save(bView);
      });
      aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "queued " } });
        save(aView);
      });
      files.set("/repo/a.txt", "mine alpha\n");
      await renderEditor("/repo/b.txt");
      await renderEditor("/repo/a.txt");
      await act(async () => {
        releaseBWrite();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(files.get("/repo/a.txt")).toBe("mine alpha\n");
    } finally {
      releaseBWrite();
      invoke.mockImplementation(defaultInvoke);
    }
  });

  it("a queued save is refused after an undo and a quiet reload", async () => {
    let releaseBWrite!: () => void;
    const bWrite = new Promise<void>((resolve) => {
      releaseBWrite = resolve;
    });
    const files = new Map<string, string>([
      ["/repo/a.txt", "alpha\n"],
      ["/repo/b.txt", "bee\n"],
    ]);
    invoke.mockImplementation(async (command, args) => {
      const path = args?.path as string;
      if (command === "read_text_file") return files.get(path);
      if (command === "write_text_file") {
        if (path === "/repo/b.txt") await bWrite;
        files.set(path, args!.content as string);
        return null;
      }
      return defaultInvoke(command, args);
    });
    const save = (view: EditorView) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true }),
      );

    try {
      saveAutosave(false);
      const bView = await renderEditor("/repo/b.txt");
      await act(async () => {
        bView.dispatch({ changes: { from: 0, insert: "b " } });
        save(bView);
      });
      const aView = await renderEditor("/repo/a.txt");
      await act(async () => {
        aView.dispatch({ changes: { from: 0, insert: "queued " } });
        save(aView);
      });
      await act(async () => {
        aView.dispatch({ changes: { from: 0, to: 7, insert: "" } });
      });
      await act(async () => {
        files.set("/repo/a.txt", "outside\n");
        invalidateWatchedFiles(["/repo/a.txt"]);
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () =>
        vi.waitFor(() => expect(currentView().state.doc.toString()).toBe("outside\n")),
      );
      await act(async () => {
        releaseBWrite();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(files.get("/repo/a.txt")).toBe("outside\n");
    } finally {
      releaseBWrite();
      invoke.mockImplementation(defaultInvoke);
    }
  });
});
