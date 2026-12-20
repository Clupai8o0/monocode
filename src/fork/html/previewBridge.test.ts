// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  describeProblem,
  parsePreviewMessage,
  previewPagePath,
  problemsForAgent,
  withPreviewBridge,
  type PreviewProblemMessage,
} from "./previewBridge";

const page = { urlPath: "file-preview/abc/pages/home.html", localAssets: true };
const base = "monoartifact://localhost/file-preview/abc/";
const resource = (url: string): PreviewProblemMessage => ({
  type: "monocode:preview-problem",
  kind: "resource",
  url,
  detail: "",
});

describe("withPreviewBridge", () => {
  it.each([
    ["<!DOCTYPE html>\n<HTML>\n<HEAD data-x='>'>", "<title>OK</title>"],
    ['<!-- <head> -->\n<html lang="en">', "<header>Hi</header>"],
    [
      "<!-- <!DOCTYPE html> -->\n<!doctype html>",
      "<!-- <html> -->\n<header>Hi",
    ],
    ["<!DOCTYPE html>", "<script>const s = '<head>'</script>"],
    ["", "<header>Title</header>"],
    ["", "<!-- <head> <html> <!doctype html> -->\n<div>OK</div>"],
  ])("inserts a single line after %j", (before, after) => {
    const bridge = withPreviewBridge("");
    expect(bridge).toMatch(/^<script>.+<\/script>$/);
    expect(bridge.match(/<script>/g)).toHaveLength(1);
    expect(withPreviewBridge(before + after)).toBe(before + bridge + after);
  });
});

function runBridge(opaque = true) {
  const postMessage = vi.fn();
  const remove = vi.fn();
  const listeners = new Map<string, (event: unknown) => void>();
  const listen = vi.fn((name: string, handler: (event: unknown) => void) => {
    listeners.set(name, handler);
  });
  const frame = {
    parent: { postMessage },
    location: { href: base + "pages/home.html", hash: "" },
    addEventListener: listen,
    setTimeout: vi.fn(),
    innerWidth: 400,
    innerHeight: 300,
    getComputedStyle: window.getComputedStyle.bind(window),
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    alert: vi.fn(),
    confirm: vi.fn(),
    prompt: vi.fn(),
  };
  const doc = {
    baseURI: frame.location.href,
    addEventListener: listen,
    currentScript: { remove },
    cookie: "saved",
    body: document.body,
    documentElement: document.documentElement,
    createTreeWalker: document.createTreeWalker.bind(document),
    createRange: document.createRange.bind(document),
  };
  if (opaque) {
    const denied = {
      configurable: true,
      get() {
        throw new Error("opaque origin");
      },
    };
    Object.defineProperty(frame, "localStorage", denied);
    Object.defineProperty(frame, "sessionStorage", denied);
    Object.defineProperty(doc, "cookie", denied);
  }
  const source = withPreviewBridge("").slice(
    "<script>".length,
    -"</script>".length,
  );
  new Function("window", "document", source)(frame, doc);
  expect(remove).toHaveBeenCalledOnce();
  const fire = (type: string, event: unknown) => listeners.get(type)!(event);
  return { frame, doc, postMessage, fire, listen };
}

describe("in the preview frame", () => {
  it("provides isolated, enumerable storage and ignores cookies in an opaque origin", () => {
    const { frame, doc } = runBridge();
    const store = frame.localStorage;
    expect(store.getItem("theme")).toBeNull();
    expect(store.theme).toBeUndefined();
    store.theme = "blue";
    store.setItem("count", 4 as unknown as string);
    expect(store.getItem("theme")).toBe("blue");
    expect(store.count).toBe("4");
    expect("theme" in store).toBe(true);
    expect(store.hasOwnProperty("theme")).toBe(true);
    expect(store.hasOwnProperty("missing")).toBe(false);
    expect(String(store)).toBe("[object Object]");
    expect(Object.keys(store)).toEqual(["theme", "count"]);
    expect(store.key(1)).toBe("count");
    expect(store.key(2)).toBeNull();
    expect(store.length).toBe(2);
    expect(frame.sessionStorage.getItem("theme")).toBeNull();
    delete store.theme;
    expect("theme" in store).toBe(false);
    store.removeItem("count");
    expect(store.length).toBe(0);
    store.n = 123;
    expect(store.n).toBe("123");
    store.clear();
    expect(Object.keys(store)).toEqual([]);
    doc.cookie = "a=b";
    expect(doc.cookie).toBe("");
  });

  it("keeps available browser storage and cookies", () => {
    const { frame, doc } = runBridge(false);
    expect(frame.localStorage).toBe(window.localStorage);
    expect(frame.sessionStorage).toBe(window.sessionStorage);
    expect(doc.cookie).toBe("saved");
  });

  it("reports violations, resource failures, script errors and rejections within bounds", () => {
    const { fire, postMessage, listen } = runBridge();
    expect(listen).toHaveBeenCalledWith("error", expect.any(Function), true);
    fire("securitypolicyviolation", {
      blockedURI: "eval",
      effectiveDirective: "script-src",
    });
    fire("error", { target: { tagName: "LINK", href: base + "a.css" } });
    fire("error", { message: "bad script", lineno: 12 });
    fire("unhandledrejection", { reason: { message: "oops", lineNumber: 9 } });
    const reports = postMessage.mock.calls.map(([message]) =>
      parsePreviewMessage(message),
    );
    expect(reports).toMatchObject([
      { kind: "csp", url: "eval", detail: "script-src" },
      { kind: "resource", url: base + "a.css" },
      {
        kind: "script",
        detail: expect.stringMatching(/12.*bad script|bad script.*12/),
      },
      { kind: "script", detail: expect.stringMatching(/9.*oops|oops.*9/) },
    ]);
    for (let i = 0; i < 60; i++) {
      fire("error", { message: "x".repeat(400), lineno: i + 1 });
    }
    expect(postMessage).toHaveBeenCalledTimes(50);
    expect(postMessage.mock.calls[49][0].detail.length).toBeLessThanOrEqual(
      300,
    );
  });

  it("still passes a link click on after its reports ran out", () => {
    const { fire, postMessage } = runBridge();
    for (let i = 0; i < 60; i++) {
      fire("error", { message: "bad " + i, lineno: i + 1 });
    }
    const target = document.createElement("a");
    target.setAttribute("href", "https://example.org/docs");
    fire("click", { target, preventDefault: vi.fn(), isTrusted: true });
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "monocode:open-link", url: "https://example.org/docs" },
      "*",
    );
  });

  it("does not let repeated asset errors crowd out blank reports", () => {
    const { fire, postMessage, frame } = runBridge();
    for (let i = 0; i < 60; i++) {
      fire("error", { target: { tagName: "IMG", src: base + "missing.png" } });
    }
    fire("load", {});
    frame.setTimeout.mock.calls[0][0]();
    expect(postMessage.mock.calls.map(([m]) => m.kind)).toEqual([
      "resource",
      "blank",
    ]);
  });

  it("keeps silent dialog results and reports each once", () => {
    const { frame, postMessage } = runBridge();
    for (let i = 0; i < 2; i++) {
      expect(frame.alert()).toBeUndefined();
      expect(frame.confirm()).toBe(false);
      expect(frame.prompt()).toBeNull();
    }
    expect(postMessage.mock.calls.map(([m]) => m.detail)).toEqual([
      "alert",
      "confirm",
      "prompt",
    ]);
  });

  it("keeps hash navigation in the frame and sends only trusted external or sibling links", () => {
    const { fire, postMessage, listen, frame } = runBridge();
    function click(href: string, isTrusted = true, defaultPrevented = false) {
      const preventDefault = vi.fn();
      const target = document.createElement("a");
      target.setAttribute("href", href);
      fire("click", { target, preventDefault, isTrusted, defaultPrevented });
      return preventDefault;
    }
    click("https://ignored.test", false);
    expect(click("https://ignored.test", true, true)).not.toHaveBeenCalled();
    // Bubbling to the window, after the page's own handlers.
    expect(listen).toHaveBeenCalledWith("click", expect.any(Function));
    expect(click("mailto:foo@test")).toHaveBeenCalled();
    expect(click("../../outside.html")).toHaveBeenCalled();
    expect(click("#section")).toHaveBeenCalled();
    expect(frame.location.hash).toBe("#section");
    expect(click("https://example.org/docs")).toHaveBeenCalled();
    expect(click("../next.htm")).toHaveBeenCalled();
    expect(postMessage.mock.calls.map(([m]) => m)).toEqual([
      { type: "monocode:open-link", url: "https://example.org/docs" },
      { type: "monocode:preview-open-page", url: base + "next.htm" },
    ]);
  });

  it("checks a blank viewport after load and skips a zero-sized one", () => {
    const { frame, fire, postMessage } = runBridge();
    fire("load", {});
    const [check, delay] = frame.setTimeout.mock.calls[0];
    expect(delay).toBe(1500);
    frame.innerWidth = 0;
    check();
    expect(postMessage).not.toHaveBeenCalled();
    frame.innerWidth = 400;
    check();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "blank" }),
      "*",
    );
  });

  it.each([
    ["<span>visible</span>", 0, 12, false],
    ["<span>   </span>", 0, 12, true],
    ["<span>offscreen</span>", 401, 12, true],
    [
      '<span style="opacity:0.1"><b style="opacity:0.5">faded</b></span>',
      0,
      12,
      true,
    ],
    ['<span style="visibility:hidden">hidden</span>', 0, 12, true],
    [
      '<p style="visibility:hidden"><b style="visibility:visible">shown</b></p>',
      0,
      12,
      false,
    ],
    ["<canvas></canvas>", 0, 8, false],
    ['<div style="background-color:rgb(1, 2, 3)"></div>', 0, 40, false],
    ['<div style="background-color:rgba(0, 0, 0, 0)"></div>', 0, 40, true],
    ['<div style="background-color:rgb(1, 2, 3)"></div>', 0, 4000, true],
    ["BODY", 0, 40, true],
    ["<button></button>", 0, 7, true],
    ['<div style="background-image:url(a.png)"></div>', 0, 10, false],
  ] as const)(
    "checks actual boxes and ancestor styles for %s",
    (html, left, size, blank) => {
      const { frame, doc, fire, postMessage } = runBridge();
      const root = document.createElement("div");
      if (html === "BODY") {
        const body = document.createElement("body");
        body.style.backgroundColor = "rgb(1, 2, 3)";
        root.append(body);
      } else {
        root.innerHTML = html;
      }
      doc.documentElement = root;
      frame.getComputedStyle = (element: Element) => {
        const { style } = element as HTMLElement;
        return {
          ...style,
          opacity: style.opacity || "1",
          visibility: style.visibility,
          backgroundColor: style.backgroundColor,
          backgroundImage: style.backgroundImage,
        } as CSSStyleDeclaration;
      };
      const box = new DOMRect(left, 0, size, size);
      const range = document.createRange();
      vi.spyOn(range, "getClientRects").mockReturnValue([
        box,
      ] as unknown as DOMRectList);
      doc.createRange = () => range;
      vi.spyOn(
        root.firstElementChild!,
        "getBoundingClientRect",
      ).mockReturnValue(box);
      fire("load", {});
      frame.setTimeout.mock.calls[0][0]();
      expect(postMessage).toHaveBeenCalledTimes(blank ? 1 : 0);
    },
  );
});

describe("parsePreviewMessage", () => {
  it("rejects junk, unknown kinds, mistyped fields and invalid links", () => {
    for (const value of [
      null,
      5,
      "bad",
      {},
      [],
      { type: "unknown" },
      { ...resource("x"), kind: "unknown" },
      { ...resource("x"), detail: null },
      { ...resource("x"), url: 10 },
      { type: "monocode:open-link", url: "javascript:alert(1)" },
      { type: "monocode:preview-open-page", url: {} },
    ]) {
      expect(parsePreviewMessage(value)).toBeNull();
    }
  });

  it("bounds and cleans text from the frame", () => {
    const data = { ...resource("a\r\n\u0000b"), detail: "z".repeat(500) };
    expect(parsePreviewMessage(data)).toEqual({
      ...data,
      url: "ab",
      detail: "z".repeat(300),
    });
  });

  it("never opens a project sibling for a page with no project-relative base", () => {
    const url = "http://monoartifact.localhost/file-preview/abc/other.htm";
    expect(previewPagePath(url, page)).toBe("other.htm");
    expect(previewPagePath(url, { ...page, localAssets: false })).toBeNull();
  });
});

describe("describeProblem", () => {
  const describeUrl = (url: string) => describeProblem(resource(url), page);

  it("names the host and file, merging CSP and element reports", () => {
    const url = "https://cdn.example.org/libs/main.js?v=2";
    const remote = describeUrl(url);
    expect(remote.what).toBe("cdn.example.org/main.js");
    expect(remote.why).toMatch(/internet.*relative/i);
    expect(
      describeProblem(
        { ...resource(url), kind: "csp", detail: "script-src" },
        page,
      ).key,
    ).toBe(remote.key);
  });

  it("decodes paths inside the preview, including on Windows", () => {
    for (const root of [
      base,
      "http://monoartifact.localhost/file-preview/abc/",
    ]) {
      const problem = describeUrl(
        root + ".claude/img/blue%20sky.PNG?size=1#top",
      );
      expect(problem.missingPath).toBe(".claude/img/blue sky.PNG");
      expect(problem.why).toMatch(/symlink.*16 MB/i);
    }
  });

  it("explains why refused paths cannot be served and never watches them", () => {
    for (const url of [
      "monoartifact://localhost/x.js",
      base + "../other/a.css",
      base + "%2e%2e%2fa.js",
      base + "%5cfoo.js",
      base + "%00.js",
      base + "%ZZ.js",
      base + "a%0Ab.js",
    ]) {
      expect(describeUrl(url).missingPath).toBeUndefined();
    }
    expect(describeUrl("monoartifact://localhost/x.js").why).toMatch(
      /relative/i,
    );
    expect(
      describeProblem(resource(base + "a.js"), { ...page, localAssets: false })
        .why,
    ).toMatch(/outside.*project/i);
    expect(describeUrl(base + "data.json").why).toMatch(/file type.*\.js/i);
    // This app serves dot-files, so a missing one is watched like any other.
    expect(describeUrl(base + ".site.js").missingPath).toMatch(/\.site\.js$/);
  });

  it("explains blocked connections first, then eval, errors, dialogs and blank pages", () => {
    function problem(
      kind: PreviewProblemMessage["kind"],
      url: string,
      detail: string,
    ) {
      return describeProblem({ ...resource(url), kind, detail }, page);
    }
    for (const url of ["https://api.test", "wss://s.test", base + "x.js"]) {
      const connect = problem("csp", url, "connect-src");
      expect(connect.why).toMatch(/fetch.*data/i);
      expect(connect.missingPath).toBeUndefined();
    }
    expect(problem("csp", "eval", "script-src").what).toBe("eval");
    expect(problem("csp", base + "nested.html", "frame-src").why).toContain(
      "iframe",
    );
    expect(
      problem("csp", base + "script.js", "worker-src").missingPath,
    ).toBeUndefined();
    expect(problem("script", "", "line 4, bad JS").why).toContain("line 4");
    expect(problem("script", "", "Script error.").why).toContain(
      "cannot see the message",
    );
    expect(problem("script", base + "app.js", "Line 2").what).toContain(
      "app.js",
    );
    expect(problem("dialog", "", "prompt").why).toContain("prompt");
    expect(problem("blank", "", "").why).toMatch(/hidden.*script/i);
  });

  it("makes a compact, single-line-per-problem request", () => {
    const problems = [
      describeUrl(base + "a.js"),
      describeUrl("https://example.com/x.css"),
    ];
    const lines = problemsForAgent("/repo/home.html", problems).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("/repo/home.html");
    expect(lines[1]).toContain("a.js");
    expect(lines[2]).toContain("example.com/x.css");
    expect(lines[3]).toMatch(/offline.*self-contained.*relative/i);
  });
});
