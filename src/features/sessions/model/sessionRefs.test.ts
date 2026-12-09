import type { Element, Root } from "hast";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lookupSessionRef,
  lookupSessionRefTitle,
  openSessionRef,
  rehypeSessionRefs,
  setSessionRefSources,
  splitMentions,
  subscribeSessionRefs,
} from "./sessionRefs";

afterEach(() => {
  setSessionRefSources([]);
  vi.unstubAllGlobals();
});

describe("splitMentions", () => {
  it("extracts hyphenated names, UUIDs, and 8-char hex ids", () => {
    expect(splitMentions("See worker-alpha-1 and a1b2c3d4.")).toEqual([
      "See ",
      { mention: "worker-alpha-1" },
      " and ",
      { mention: "a1b2c3d4" },
      ".",
    ]);

    const uuid = "12345678-1234-1234-1234-123456789abc";
    expect(splitMentions(`(${uuid})`)).toEqual(["(", { mention: uuid }, ")"]);
  });

  it("ignores mentions inside paths, URLs, and file extensions", () => {
    expect(splitMentions("src/worker-alpha/index.ts")).toEqual([
      "src/worker-alpha/index.ts",
    ]);
    expect(splitMentions("https://example.com/my-page")).toEqual([
      "https://example.com/my-page",
    ]);
    expect(splitMentions("worker-alpha.ts")).toEqual(["worker-alpha.ts"]);
    expect(splitMentions("a1b2c3d4/file")).toEqual(["a1b2c3d4/file"]);
  });

  it("handles empty and plain text", () => {
    expect(splitMentions("")).toEqual([]);
    expect(splitMentions("plain words only")).toEqual(["plain words only"]);
  });
});

describe("rehypeSessionRefs", () => {
  it("wraps mentions in prose and skips a, button, pre, script, and style", () => {
    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          properties: {},
          children: [
            { type: "text", value: "Check my-worker now and " },
            {
              type: "element",
              tagName: "a",
              properties: { href: "https://example.com" },
              children: [{ type: "text", value: "my-worker" }],
            },
            {
              type: "element",
              tagName: "button",
              properties: {},
              children: [{ type: "text", value: "my-worker" }],
            },
          ],
        },
        {
          type: "element",
          tagName: "pre",
          properties: {},
          children: [
            {
              type: "element",
              tagName: "code",
              properties: {},
              children: [{ type: "text", value: "my-worker" }],
            },
          ],
        },
        {
          type: "element",
          tagName: "script",
          properties: {},
          children: [{ type: "text", value: "my-worker" }],
        },
        {
          type: "element",
          tagName: "style",
          properties: {},
          children: [{ type: "text", value: "my-worker" }],
        },
      ],
    };

    rehypeSessionRefs()(tree);

    const p = tree.children[0] as Element;
    expect(p.children[0]).toEqual({ type: "text", value: "Check " });
    expect(p.children[1]).toEqual({
      type: "element",
      tagName: "span",
      properties: { dataSessionRef: "my-worker" },
      children: [{ type: "text", value: "my-worker" }],
    });
    expect(p.children[2]).toEqual({ type: "text", value: " now and " });

    const a = p.children[3] as Element;
    expect(a.children).toEqual([{ type: "text", value: "my-worker" }]);
    const button = p.children[4] as Element;
    expect(button.children).toEqual([{ type: "text", value: "my-worker" }]);

    const pre = tree.children[1] as Element;
    const preCode = pre.children[0] as Element;
    expect(preCode.children).toEqual([{ type: "text", value: "my-worker" }]);

    const script = tree.children[2] as Element;
    expect(script.children).toEqual([{ type: "text", value: "my-worker" }]);

    const style = tree.children[3] as Element;
    expect(style.children).toEqual([{ type: "text", value: "my-worker" }]);
  });

  it("marks inline code spans that are a single mention or a 3..80 char title candidate", () => {
    const longText = "x".repeat(81);
    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          properties: {},
          children: [
            {
              type: "element",
              tagName: "code",
              properties: {},
              children: [{ type: "text", value: "Fix login bug" }],
            },
            {
              type: "element",
              tagName: "code",
              properties: {},
              children: [{ type: "text", value: "ab" }],
            },
            {
              type: "element",
              tagName: "code",
              properties: {},
              children: [{ type: "text", value: longText }],
            },
          ],
        },
      ],
    };

    rehypeSessionRefs()(tree);

    const p = tree.children[0] as Element;
    const titleCode = p.children[0] as Element;
    expect(titleCode.tagName).toBe("code");
    expect(titleCode.children).toEqual([
      {
        type: "element",
        tagName: "span",
        properties: { dataSessionRef: "Fix login bug" },
        children: [{ type: "text", value: "Fix login bug" }],
      },
    ]);

    const shortCode = p.children[1] as Element;
    expect(shortCode.children).toEqual([{ type: "text", value: "ab" }]);

    const longCode = p.children[2] as Element;
    expect(longCode.children).toEqual([{ type: "text", value: longText }]);
  });
});

describe("sessionRefs index", () => {
  it("indexes id, short id, providerSessionId, and titles >= 3 chars with later entries winning", () => {
    const id1 = "11112222-aaaa-bbbb-cccc-000000000001";
    const id2 = "33334444-aaaa-bbbb-cccc-000000000002";

    setSessionRefSources([
      { id: id1, title: "Shared title", providerSessionId: "prov-1" },
      { id: id2, title: "Shared title", providerSessionId: "prov-2" },
      { id: "short-id-1", title: "hi" },
    ]);

    expect(lookupSessionRef(id1)).toBe(id1);
    expect(lookupSessionRef("11112222")).toBe(id1);
    expect(lookupSessionRef("prov-1")).toBe(id1);
    expect(lookupSessionRef("Shared title")).toBe(id2);
    expect(lookupSessionRef("33334444")).toBe(id2);
    expect(lookupSessionRef("prov-2")).toBe(id2);
    expect(lookupSessionRef("hi")).toBeUndefined();
    expect(lookupSessionRefTitle(id2)).toBe("Shared title");
  });

  it("notifies subscribers only when the index map actually changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSessionRefs(listener);

    setSessionRefSources([{ id: "abcd1234-1", title: "Build UI" }]);
    expect(listener).toHaveBeenCalledTimes(1);

    // Same effective content does not notify.
    setSessionRefSources([{ id: "abcd1234-1", title: "Build UI" }]);
    expect(listener).toHaveBeenCalledTimes(1);

    // Changing title notifies.
    setSessionRefSources([{ id: "abcd1234-1", title: "Build Frontend" }]);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    setSessionRefSources([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("dispatches monocode:open-session from openSessionRef", () => {
    const dispatchEvent = vi.fn(() => true);
    vi.stubGlobal("window", { dispatchEvent });

    openSessionRef("sess-123");
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    const event = dispatchEvent.mock.calls[0][0] as CustomEvent<{
      sessionId: string;
    }>;
    expect(event.type).toBe("monocode:open-session");
    expect(event.detail).toEqual({ sessionId: "sess-123" });
  });
});
