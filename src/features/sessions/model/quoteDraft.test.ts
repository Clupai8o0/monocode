import { describe, expect, it, vi } from "vitest";
import {
  ADD_TO_CHAT_EVENT,
  acknowledgeQuoteRequest,
  appendDraftLine,
  appendSelectionQuote,
  composerSeedForAddToChat,
  consumeQuoteRequest,
  isMarkdownBlockquotePosition,
  removeDraftLine,
  requestAddToChat,
  type AddToChatRequest,
  type QuoteRequest,
} from "./quoteDraft";

describe("appendSelectionQuote", () => {
  it("formats a multiline selection and leaves room for a reply", () => {
    expect(appendSelectionQuote("", " line one\r\nline two ")).toBe(
      "> line one\n> line two\n\n",
    );
  });

  it("preserves intentional blank lines inside a quote", () => {
    expect(appendSelectionQuote("", "one\n\ntwo")).toBe("> one\n>\n> two\n\n");
  });

  it.each([
    ["draft", "draft\n\n> quote\n\n"],
    ["draft\n", "draft\n\n> quote\n\n"],
    ["draft\n\n", "draft\n\n> quote\n\n"],
  ])("separates an existing draft %#", (draft, expected) => {
    expect(appendSelectionQuote(draft, "quote")).toBe(expected);
  });

  it("ignores whitespace-only selections", () => {
    expect(appendSelectionQuote("draft", "  \n ")).toBe("draft");
  });
});

describe("composerSeedForAddToChat", () => {
  it("preserves the requested insertion mode for a new composer", () => {
    expect(composerSeedForAddToChat("selected")).toBe("> selected\n\n");
    expect(composerSeedForAddToChat("Comment", "plain")).toBe("Comment\n\n");
  });
});

describe("isMarkdownBlockquotePosition", () => {
  it("recognizes tokens after nested quote markers", () => {
    const text = "plain /one\n> /two\n  >> @file";
    expect(isMarkdownBlockquotePosition(text, text.indexOf("/one"))).toBe(
      false,
    );
    expect(isMarkdownBlockquotePosition(text, text.indexOf("/two"))).toBe(true);
    expect(isMarkdownBlockquotePosition(text, text.indexOf("@file"))).toBe(
      true,
    );
  });
});

describe("consumeQuoteRequest", () => {
  const request: QuoteRequest = { id: 1, text: "selected" };

  it("consumes a request once", () => {
    expect(consumeQuoteRequest("draft", null, request)).toEqual({
      draft: "draft\n\n> selected\n\n",
      consumedId: 1,
      changed: true,
    });
    expect(consumeQuoteRequest("draft", 1, request)).toEqual({
      draft: "draft",
      consumedId: 1,
      changed: false,
    });
  });

  it("accepts a new id even when the text is identical", () => {
    expect(
      consumeQuoteRequest("", 1, { id: 2, text: "selected" }),
    ).toMatchObject({ consumedId: 2, changed: true });
  });

  it("inserts plain text without quoting", () => {
    expect(
      consumeQuoteRequest("draft", null, {
        id: 3,
        text: "Note: Auth\n\nUse a cookie.",
        mode: "plain",
      }),
    ).toEqual({
      draft: "draft\n\nNote: Auth\n\nUse a cookie.\n\n",
      consumedId: 3,
      changed: true,
    });
  });
});

describe("acknowledgeQuoteRequest", () => {
  it("clears only the request that was acknowledged", () => {
    const current: QuoteRequest = { id: 2, text: "newer" };
    expect(acknowledgeQuoteRequest(current, 2)).toBeUndefined();
    expect(acknowledgeQuoteRequest(current, 1)).toBe(current);
  });
});

describe("appendDraftLine", () => {
  it("appends a line on its own line without quote markers", () => {
    expect(appendDraftLine("", "Ship feature")).toBe("Ship feature");
    expect(appendDraftLine("Ship feature", "Write tests")).toBe(
      "Ship feature\nWrite tests",
    );
    expect(appendDraftLine("Intro\n", "Ship feature")).toBe(
      "Intro\nShip feature",
    );
  });

  it("does nothing when the line is already present", () => {
    expect(appendDraftLine("  Ship feature  \nOther", "Ship feature")).toBe(
      "  Ship feature  \nOther",
    );
  });
});

describe("removeDraftLine", () => {
  it("removes a single matching line by trimmed comparison and tidies blank lines", () => {
    expect(removeDraftLine("Ship feature", "Ship feature")).toBe("");
    expect(removeDraftLine("Ship feature\nShip feature", "Ship feature")).toBe(
      "Ship feature",
    );
    expect(removeDraftLine("Intro\n\n  Ship feature  ", "Ship feature")).toBe(
      "Intro",
    );
    expect(removeDraftLine("Ship feature\n\nOutro", "Ship feature")).toBe(
      "Outro",
    );
    expect(
      removeDraftLine("Intro\n\nShip feature\n\nOutro", "Ship feature"),
    ).toBe("Intro\n\nOutro");
    expect(removeDraftLine("Keep me", "Missing")).toBe("Keep me");
  });
});

describe("consumeQuoteRequest line modes", () => {
  it("handles line and removeLine modes", () => {
    expect(
      consumeQuoteRequest("Intro", null, {
        id: 10,
        text: "Run tests",
        mode: "line",
      }),
    ).toEqual({
      draft: "Intro\nRun tests",
      consumedId: 10,
      changed: true,
    });

    expect(
      consumeQuoteRequest("Intro\nRun tests", 10, {
        id: 11,
        text: "Run tests",
        mode: "line",
      }),
    ).toEqual({
      draft: "Intro\nRun tests",
      consumedId: 11,
      changed: false,
    });

    expect(
      consumeQuoteRequest("Intro\nRun tests", 11, {
        id: 12,
        text: "Run tests",
        mode: "removeLine",
      }),
    ).toEqual({
      draft: "Intro",
      consumedId: 12,
      changed: true,
    });
  });

  it("includes sessionId in requestAddToChat event detail when provided", () => {
    const received: AddToChatRequest[] = [];
    const dispatchEvent = vi.fn((event: Event) => {
      received.push((event as CustomEvent<AddToChatRequest>).detail);
      return true;
    });
    vi.stubGlobal("window", { dispatchEvent });
    try {
      requestAddToChat("Run tests", "line", "sess-42");
      expect(dispatchEvent).toHaveBeenCalledTimes(1);
      expect(dispatchEvent.mock.calls[0][0].type).toBe(ADD_TO_CHAT_EVENT);
      expect(received).toEqual([
        { text: "Run tests", mode: "line", sessionId: "sess-42" },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
