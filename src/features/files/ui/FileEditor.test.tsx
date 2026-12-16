// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readTextFileVersioned, revealPath } from "../../../platform/tauri/fs";
import { FileEditor } from "./FileEditor";

vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/fs")>()),
  readTextFileVersioned: vi.fn(),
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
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

it("reveals an oversized file in Finder instead of reading it again", async () => {
  const button = await openWithError(tooLarge);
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
