// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionStatus } from "../model/statusStrip";
import { CompactionsLabel, StatusLine, StatusStrip } from "./StatusStrip";

const openUrl = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

describe("StatusLine", () => {
  it("renders coloured runs as styled spans", () => {
    const html = renderToStaticMarkup(
      createElement(StatusLine, {
        line: "\x1b[38;2;1;2;3mOpus\x1b[0m │ 25%",
      }),
    );
    expect(html).toContain('<span style="color:rgb(1,2,3)">Opus</span>');
    expect(html).toContain("Nerd Font");
    expect(html).toContain("│ 25%");
  });
});

describe("CompactionsLabel", () => {
  it("renders nothing for zero compactions", () => {
    expect(
      renderToStaticMarkup(createElement(CompactionsLabel, { compactions: 0 })),
    ).toBe("");
  });

  it("uses singular for 1, warning tone at 2, and error tone at 3+", () => {
    const one = renderToStaticMarkup(
      createElement(CompactionsLabel, { compactions: 1 }),
    );
    expect(one).toContain("1 compaction<");
    expect(one).toContain("text-content/45");

    const two = renderToStaticMarkup(
      createElement(CompactionsLabel, { compactions: 2 }),
    );
    expect(two).toContain("2 compactions<");
    expect(two).toContain("amber");

    const three = renderToStaticMarkup(
      createElement(CompactionsLabel, { compactions: 3 }),
    );
    expect(three).toContain("3 compactions<");
    expect(three).toContain("red");
  });
});

describe("StatusStrip", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    openUrl.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("renders nothing when there are no links and no legacy line", () => {
    const empty: SessionStatus = {
      data: { compactions: 1 },
      line: '{"compactions": 1}',
      links: [],
    };
    act(() => root.render(createElement(StatusStrip, { status: empty })));
    expect(container.querySelector("[data-status-strip]")).toBeNull();
  });

  it("renders two chips with data-artifact-link for two artifact links and opens them on click", () => {
    const urlA = "https://claude.ai/artifact/aaaa1111bbbb";
    const urlB = "https://claude.ai/code/artifact/cccc2222dddd";
    const status: SessionStatus = {
      data: null,
      line: null,
      links: [urlA, urlB],
    };
    act(() => root.render(createElement(StatusStrip, { status })));

    const strip = container.querySelector("[data-status-strip]");
    expect(strip).not.toBeNull();

    const chips = [
      ...container.querySelectorAll<HTMLButtonElement>("[data-artifact-link]"),
    ];
    expect(chips).toHaveLength(2);
    expect(chips[0].getAttribute("data-artifact-link")).toBe(urlA);
    expect(chips[0].textContent).toContain("aaaa1111");
    expect(chips[1].getAttribute("data-artifact-link")).toBe(urlB);
    expect(chips[1].textContent).toContain("cccc2222");

    act(() => {
      chips[0].click();
    });
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(urlA);
  });

  it("renders an older status script's non-JSON ANSI line", () => {
    const status: SessionStatus = {
      data: null,
      line: "\x1b[31mmain\x1b[0m · ok",
      links: [],
    };
    act(() => root.render(createElement(StatusStrip, { status })));
    const strip = container.querySelector("[data-status-strip]");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("main · ok");
  });
});
