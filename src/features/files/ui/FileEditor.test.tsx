// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  gitDiffFiles,
  notifyGitChanged,
  readTextFileVersioned,
  revealPath,
} from "../../../platform/tauri/fs";
import { invalidateWatchedFiles } from "../model/fileWatch";
import { FileEditor } from "./FileEditor";

vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/fs")>()),
  readTextFileVersioned: vi.fn(),
  gitDiffFiles: vi.fn(async () => ({ files: [] })),
  gitFileDiff: vi.fn(async () => ({ original: "start", current: "start" })),
  statFiles: vi.fn(async (paths: string[]) =>
    paths.map((path) => ({ path, mtimeMs: null })),
  ),
  revealPath: vi.fn(async () => {}),
}));

vi.mock("../../../platform/tauri/platform", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/platform")>()),
  IS_MAC: true,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const path = "/repo/log.txt";
const tooLarge = "File is too large to edit (9.4 MB; maximum 8 MB).";

async function openWithError(error: unknown, file = path) {
  vi.mocked(readTextFileVersioned).mockRejectedValue(error);
  await act(async () =>
    root.render(
      <FileEditor path={file} cwd="/repo" active onDirtyChange={vi.fn()} />,
    ),
  );
  return container.querySelector("button");
}

it("skips Git for an unchanged diff editor when an edit in another folder reports no paths", async () => {
  vi.mocked(readTextFileVersioned).mockResolvedValue({
    content: "start", version: "v1", size: 5,
  });
  await act(async () => {
    root.render(
      <FileEditor path={path} cwd="/repo" active showDiff onDirtyChange={vi.fn()} />,
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(gitDiffFiles).toHaveBeenCalledWith("/repo");
  vi.mocked(gitDiffFiles).mockClear();
  await act(async () => {
    invalidateWatchedFiles();
    notifyGitChanged({ cwd: "/other" });
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(gitDiffFiles).not.toHaveBeenCalled();

  vi.mocked(readTextFileVersioned).mockResolvedValue({
    content: "new", version: "v2", size: 3,
  });
  await act(async () => {
    invalidateWatchedFiles([path]);
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(gitDiffFiles).toHaveBeenCalledOnce();
});

it("reveals an oversized file in Finder instead of reading it again", async () => {
  const button = await openWithError(tooLarge);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(button?.textContent?.trim()).toBe("Show in Finder");
  expect(container.textContent).not.toContain("Retry");
  await act(async () => button!.click());
  expect(revealPath).toHaveBeenCalledWith(path);
  expect(readTextFileVersioned).toHaveBeenCalledOnce();
});

it("does not offer local Finder for an oversized remote file", async () => {
  await openWithError(new Error(tooLarge), "remote://host/repo/log.txt");
  expect(container.textContent).toContain(tooLarge);
  expect(container.textContent).not.toContain("Show in Finder");
  expect(container.textContent).not.toContain("Retry");
});

it("still retries other read errors", async () => {
  const button = await openWithError(new Error("Permission denied"));
  expect(button?.textContent?.trim()).toBe("Retry");
  await act(async () => button!.click());
  expect(readTextFileVersioned).toHaveBeenCalledTimes(2);
  expect(revealPath).not.toHaveBeenCalled();
});

it("recovers after a failed open and a failed re-read without retrying in a loop", async () => {
  const button = await openWithError(new Error("Permission denied"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(container.querySelector("button")).toBe(button);
  expect(readTextFileVersioned).toHaveBeenCalledTimes(2);

  async function changed() {
    await act(async () => {
      invalidateWatchedFiles([path]);
      await vi.advanceTimersByTimeAsync(100);
    });
  }

  vi.mocked(readTextFileVersioned).mockResolvedValue({
    content: "restored",
    version: "v1",
    size: 8,
  });
  await changed();
  expect(container.querySelector(".cm-content")?.textContent).toContain(
    "restored",
  );
  vi.mocked(readTextFileVersioned).mockRejectedValue(new Error("Read failed"));
  await changed();
  expect(container.textContent).toContain("Read failed");
  vi.mocked(readTextFileVersioned).mockResolvedValue({
    content: "rebuilt",
    version: "v2",
    size: 7,
  });
  await changed();
  expect(container.querySelector(".cm-content")?.textContent).toContain(
    "rebuilt",
  );
});
