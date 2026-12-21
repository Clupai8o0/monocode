// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copyText } from "../../../platform/tauri/clipboard";
import {
  openPathWithDefaultApp,
  readTextFileVersioned,
  revealPath,
} from "../../../platform/tauri/fs";
import { defaultAppName } from "../model/openInApp";
import { FileEditor } from "./FileEditor";
import { OpenInAppBar, OpenInAppCard, SAVE_FIRST } from "./OpenInApp";

vi.mock("../model/openInApp", async (original) => ({
  ...(await original<typeof import("../model/openInApp")>()),
  defaultAppName: vi.fn(),
}));
vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/fs")>()),
  openPathWithDefaultApp: vi.fn(async () => {}),
  revealPath: vi.fn(async () => {}),
  readTextFileVersioned: vi.fn(),
}));
vi.mock("../../../platform/tauri/clipboard", () => ({
  copyText: vi.fn(async () => {}),
}));
vi.mock("../model/fileWatch", () => ({ watchFile: () => () => {} }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(defaultAppName).mockResolvedValue(null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function openButton() {
  return host.querySelector<HTMLButtonElement>("[data-open-in-app]")!;
}

it.each([
  ["budget.XLSX", "Microsoft Excel", "Open in Microsoft Excel"],
  ["paper.docx", null, "Open in app"],
] as const)("offers open, reveal and copy for %s", async (file, app, label) => {
  const path = `/repo/${file}`;
  vi.mocked(defaultAppName).mockResolvedValue(app);
  await act(async () => root.render(<OpenInAppCard path={path} />));
  expect(host.textContent).toContain(file);
  expect(host.textContent).toContain(
    "MonoCode doesn't preview this kind of file.",
  );
  expect(openButton().textContent).toBe(label);
  await act(async () => openButton().click());
  expect(openPathWithDefaultApp).toHaveBeenCalledWith(path);
  for (const label of ["Reveal", "Copy path"]) {
    const button = Array.from(host.querySelectorAll("button")).find(
      (item) => item.textContent === label,
    );
    await act(async () => button!.click());
  }
  expect(revealPath).toHaveBeenCalledWith(path);
  expect(copyText).toHaveBeenCalledWith(path);
});

it.each([
  ["data.csv", "Spreadsheet as text", "Numbers", "Open in Numbers"],
  ["data.TSV", "Spreadsheet as text", null, "Open in app"],
  ["notes.ipynb", "Notebook as JSON", "Code", "Open in Code"],
  ["paper.tex", "LaTeX source", null, "Open in app"],
] as const)("labels the editor bar for %s", async (file, kind, app, label) => {
  vi.mocked(defaultAppName).mockResolvedValue(app);
  await act(async () => root.render(<OpenInAppBar path={file} />));
  expect(host.textContent).toContain(kind);
  expect(openButton().textContent).toBe(label);
});

it("reports an open failure inline and clears it on retry", async () => {
  vi.mocked(openPathWithDefaultApp).mockRejectedValueOnce("No associated app");
  await act(async () => root.render(<OpenInAppBar path="/repo/data.csv" />));
  await act(async () => openButton().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "No associated app",
  );
  await act(async () => openButton().click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("skips remote paths before looking up an app", async () => {
  await act(async () =>
    root.render(
      <>
        <OpenInAppCard path="remote://host/repo/book.xlsx" />
        <OpenInAppBar path="remote://host/repo/data.csv" />
      </>,
    ),
  );
  expect(openButton()).toBeNull();
  expect(defaultAppName).not.toHaveBeenCalled();
});

it("keeps a CSV editable beneath the app button", async () => {
  vi.mocked(defaultAppName).mockResolvedValue("Numbers");
  vi.mocked(readTextFileVersioned).mockResolvedValueOnce({
    content: "name,cost",
    version: "v1",
    size: 9,
  });
  await act(async () =>
    root.render(
      <FileEditor
        path="/repo/data.csv"
        cwd="/repo"
        active
        onDirtyChange={vi.fn()}
      />,
    ),
  );
  expect(openButton().textContent).toBe("Open in Numbers");
  expect(host.querySelector(".cm-content")?.textContent).toBe("name,cost");
});

it("protects direct editor mounts from binary reads and keeps oversized CSVs openable", async () => {
  const render = (path: string) =>
    act(async () =>
      root.render(
        <FileEditor path={path} cwd="/repo" active onDirtyChange={vi.fn()} />,
      ),
    );
  await render("/repo/deck.pptx");
  expect(readTextFileVersioned).not.toHaveBeenCalled();
  expect(openButton().textContent).toBe("Open in app");
  vi.mocked(readTextFileVersioned).mockRejectedValueOnce(
    "File is too large to edit",
  );
  await render("/repo/data.csv");
  expect(host.textContent).toContain("File is too large to edit");
  expect(host.textContent).toContain("Spreadsheet as text");
  expect(openButton().textContent).toBe("Open in app");
});

it("asks to save first while the editor has unsaved edits", async () => {
  const render = (dirty: boolean) =>
    act(async () =>
      root.render(<OpenInAppBar path="/repo/data.csv" dirty={dirty} />),
    );
  await render(true);
  await act(async () => openButton().click());
  expect(openPathWithDefaultApp).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(SAVE_FIRST);
  await render(false);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => openButton().click());
  expect(openPathWithDefaultApp).toHaveBeenCalledWith("/repo/data.csv");
});

it("edits a text .key file and shows the card only for a Keynote file", async () => {
  const render = (path: string) =>
    act(async () =>
      root.render(
        <FileEditor path={path} cwd="/repo" active onDirtyChange={vi.fn()} />,
      ),
    );
  vi.mocked(readTextFileVersioned).mockResolvedValueOnce({
    content: "-----BEGIN PRIVATE KEY-----",
    version: "v1",
    size: 27,
  });
  await render("/repo/server.key");
  expect(host.querySelector(".cm-content")?.textContent).toBe(
    "-----BEGIN PRIVATE KEY-----",
  );
  expect(openButton()).toBeNull();
  vi.mocked(readTextFileVersioned).mockRejectedValueOnce(
    new Error("Binary files cannot be edited."),
  );
  await render("/repo/Talk.key");
  expect(host.textContent).toContain(
    "MonoCode doesn't preview this kind of file.",
  );
  expect(openButton().textContent).toBe("Open in app");
});
