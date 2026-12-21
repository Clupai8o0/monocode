// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { readTextFileVersioned, statFiles } from "../../../platform/tauri/fs";
import { watchFile } from "../../files/model/fileWatch";
import { HANDOFF_FILE, summarizeHandoff, useHandoff } from "./handoff";

vi.mock("../../../platform/tauri/fs", () => ({
  readTextFileVersioned: vi.fn(),
  statFiles: vi.fn(),
  isMissingFileError: (error: unknown) => error === "ENOENT",
}));
vi.mock("../../files/model/fileWatch", () => ({ watchFile: vi.fn() }));

describe("summarizeHandoff", () => {
  it("takes two plain lines under the latest entry, ignoring the preamble", () => {
    expect(
      summarizeHandoff(
        [
          "# Project",
          "Overview",
          "## **21 Dec** · `main`",
          "",
          "- **Why:** [details](docs/plan.md)",
          "* __Next__ try `dev`",
          "Third line",
        ].join("\r\n"),
      ),
    ).toEqual({
      heading: "21 Dec · main",
      lines: ["Why: details", "Next try dev"],
    });
  });

  it("doesn't borrow lines from older entries", () => {
    expect(summarizeHandoff("## Now\n1. Start\n## Before\nOld")).toEqual({
      heading: "Now",
      lines: ["Start"],
    });
    expect(summarizeHandoff("# New\n- Current\n# Old\n- Previous")).toEqual({
      heading: "New",
      lines: ["Current"],
    });
  });

  it("ignores example headings and commands in fenced code", () => {
    expect(
      summarizeHandoff(
        [
          "~~~md",
          "## Example",
          "~~~",
          "## Current",
          "```sh",
          "npm test",
          "```",
          "- Next step",
        ].join("\n"),
      ),
    ).toEqual({ heading: "Current", lines: ["Next step"] });
  });

  it("handles a lone title, plain text, long lines and empty files", () => {
    expect(summarizeHandoff("# Title\n\nParagraph")).toEqual({
      heading: "Title",
      lines: ["Paragraph"],
    });
    expect(summarizeHandoff("x".repeat(221))).toEqual({
      heading: "",
      lines: ["x".repeat(219) + "…"],
    });
    expect(summarizeHandoff(" \r\n ")).toBeNull();
  });
});

it("watches a missing file, ignores stale reads, and tears down on project change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const path = `/p/${HANDOFF_FILE}`;
  const unwatch = vi.fn();
  vi.mocked(watchFile).mockReturnValue(unwatch);
  vi.mocked(statFiles).mockResolvedValue([{ path, mtimeMs: 123 }]);
  const file = (content: string) => ({
    content,
    version: "v1",
    size: content.length,
  });
  let finish!: (value: ReturnType<typeof file>) => void;
  vi.mocked(readTextFileVersioned)
    .mockRejectedValueOnce("ENOENT")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(file("## Latest"))
    .mockRejectedValueOnce("ENOENT");
  let state: ReturnType<typeof useHandoff>;
  function Probe({ project }: { project: string }) {
    state = useHandoff(project);
    return null;
  }
  try {
    await act(async () =>
      root.render(createElement(Probe, { project: "/p/" })),
    );
    expect(state!).toEqual({ status: "none" });
    expect(watchFile).toHaveBeenCalledWith(path, expect.any(Function));
    const refresh = vi.mocked(watchFile).mock.calls[0][1];
    await act(async () => {
      refresh();
      refresh();
    });
    await act(async () => finish(file("## Stale")));
    expect(state!).toEqual({
      status: "ready",
      path,
      summary: { heading: "Latest", lines: [] },
      mtimeMs: 123,
    });
    await act(async () => root.render(createElement(Probe, { project: "/q" })));
    expect(unwatch).toHaveBeenCalledOnce();
    expect(state!).toEqual({ status: "none" });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(unwatch).toHaveBeenCalledTimes(2);
});

it("stops at a second top-level entry", () => {
  expect(
    summarizeHandoff("# Today\nCurrent work\n# Yesterday\n## Details\nOld work\n"),
  ).toEqual({ heading: "Today", lines: ["Current work"] });
});
