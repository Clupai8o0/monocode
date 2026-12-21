import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import {
  defaultAppName,
  isOpenInAppBinaryPath,
  isOpenInAppPath,
  isOpenInAppReadError,
  OPEN_IN_APP_BINARY,
  OPEN_IN_APP_EXTENSIONS,
  openInAppLabel,
  openInAppTextKind,
} from "./openInApp";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

it("separates Office documents from editable text, regardless of case", () => {
  const binary = ["xlsx", "xls", "numbers", "docx", "pptx", "pages"];
  const text = ["csv", "tsv", "ipynb", "tex"];
  expect(OPEN_IN_APP_EXTENSIONS).toEqual(new Set([...binary, ...text, "key"]));
  expect(OPEN_IN_APP_BINARY).toEqual(new Set(binary));
  for (const ext of OPEN_IN_APP_EXTENSIONS) {
    const path = `/repo/Version.2.${ext.toUpperCase()}`;
    expect(isOpenInAppPath(path)).toBe(true);
    expect(isOpenInAppBinaryPath(path)).toBe(binary.includes(ext));
    expect(Boolean(openInAppTextKind(path))).toBe(text.includes(ext));
  }
});

it("opens .key as text and only shows the card when it is not text", () => {
  // A PEM private key stays editable; a Keynote file fails the text read.
  expect(isOpenInAppPath("/repo/server.key")).toBe(true);
  expect(isOpenInAppBinaryPath("/repo/server.key")).toBe(false);
  expect(openInAppTextKind("/repo/server.key")).toBeUndefined();
  expect(
    isOpenInAppReadError("/repo/Talk.key", "Binary files cannot be edited."),
  ).toBe(true);
  expect(
    isOpenInAppReadError("/repo/Talk.KEY", "File is not valid UTF-8."),
  ).toBe(true);
  // Keynote decks are often over the 8 MB text limit.
  expect(
    isOpenInAppReadError("/repo/Talk.key", "File is too large to edit (9 MB)."),
  ).toBe(true);
  expect(isOpenInAppReadError("/repo/Talk.key", "Permission denied")).toBe(
    false,
  );
  expect(
    isOpenInAppReadError("/repo/a.bin", "Binary files cannot be edited."),
  ).toBe(false);
});

it.each(["csv", "file.csv.bak", "work.xlsx/notes", "file.", "file.pdf"])(
  "ignores unsupported paths like %s",
  async (path) => {
    expect(isOpenInAppPath(path)).toBe(false);
    expect(await defaultAppName(path)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  },
);

it("shares pending and completed lookups per lower-case extension", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce("Numbers")
    .mockResolvedValueOnce(null);
  const first = defaultAppName("/repo/one.CsV");
  const second = defaultAppName("/other/two.csv");
  expect(await Promise.all([first, second])).toEqual(["Numbers", "Numbers"]);
  expect(await defaultAppName("/repo/three.CSV")).toBe("Numbers");
  expect(invoke).toHaveBeenCalledWith("default_app_name", {
    path: "/repo/one.CsV",
  });
  expect(await defaultAppName("/repo/book.xls")).toBeNull();
  expect(await defaultAppName("/repo/other.XLS")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("never uses a local handler for a remote path, even with a warm cache", async () => {
  vi.mocked(invoke).mockResolvedValue("Numbers");
  await defaultAppName("/repo/file.xlsx");
  for (const ext of OPEN_IN_APP_EXTENSIONS) {
    const path = `${REMOTE_PATH_PREFIX}host/repo/file.${ext}`;
    expect(isOpenInAppPath(path)).toBe(false);
    expect(isOpenInAppBinaryPath(path)).toBe(false);
    expect(openInAppTextKind(path)).toBeUndefined();
    expect(await defaultAppName(path)).toBeNull();
  }
  expect(invoke).toHaveBeenCalledOnce();
});

it("falls back on lookup failure and allows the next lookup to recover", async () => {
  vi.mocked(invoke)
    .mockRejectedValueOnce("offline")
    .mockResolvedValueOnce("TeXShop");
  expect(openInAppLabel(await defaultAppName("paper.tex"))).toBe("Open in app");
  expect(openInAppLabel(await defaultAppName("paper.tex"))).toBe(
    "Open in TeXShop",
  );
});
