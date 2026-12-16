import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HandedOffLink } from "../model/session";
import { HandedOffNotice } from "./HandedOffNotice";
import { HandoffOfferBar } from "./HandoffOfferBar";
import { UsageLimitNotice } from "./UsageLimitNotice";

const noop = () => {};
const long = { reason: "long" as const, contextUsed: 152_400 };
const hint = "Continues in a new session with a summary, same working copy.";

function bar(props: Partial<Parameters<typeof HandoffOfferBar>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(HandoffOfferBar, { offer: long, onHandOff: noop, ...props }),
  );
}

function link(reason: HandedOffLink["reason"]): HandedOffLink {
  return { sessionId: "s2", title: "Fix the sidebar", reason, at: 1 };
}

describe("HandoffOfferBar", () => {
  it("renders nothing for a usage limit offer", () => {
    expect(bar({ offer: { reason: "limit" } })).toBe("");
  });

  it("shows the context size in thousands and the status root", () => {
    const html = bar();
    expect(html).toContain('data-handoff-offer="long"');
    expect(html).toContain('role="status"');
    expect(html).toContain("Long thread · 152K context");
    expect(html).toContain(`>${hint}<`);
    expect(html).toMatch(/data-handoff-start[^>]*>[\s\S]*Hand off</);
  });

  it("omits the context size under 1000 tokens", () => {
    for (const contextUsed of [0, 999]) {
      const html = bar({ offer: { reason: "long", contextUsed } });
      expect(html).toContain(">Long thread<");
      expect(html).not.toContain("0K");
      expect(html).not.toContain("context");
    }
    const atThreshold = bar({ offer: { reason: "long", contextUsed: 1000 } });
    expect(atThreshold).toContain("Long thread · 1K context");
  });

  it("appends the target to the button", () => {
    expect(bar({ target: "Pro · cx" })).toContain("Hand off to Pro · cx");
  });

  it("shows a busy, disabled button while preparing", () => {
    const html = bar({ target: "Pro · cx", preparing: true });
    expect(html).toContain("Writing brief…");
    expect(html).not.toContain("Hand off to");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"/);
  });

  it("shows Not now only with onDismiss", () => {
    expect(bar()).not.toContain("data-handoff-dismiss");
    const html = bar({ onDismiss: noop });
    expect(html).toContain("data-handoff-dismiss");
    expect(html).toContain("Not now");
  });
});

describe("UsageLimitNotice hand off", () => {
  for (const variant of ["composer", "mono"] as const) {
    it(`shows Hand off only with onHandOff (${variant})`, () => {
      const without = renderToStaticMarkup(
        createElement(UsageLimitNotice, { limit: {}, variant }),
      );
      expect(without).not.toContain("data-handoff-start");
      expect(without).not.toContain(hint);
      const html = renderToStaticMarkup(
        createElement(UsageLimitNotice, {
          limit: {},
          variant,
          onHandOff: noop,
          handOffTarget: "Pro · cx",
        }),
      );
      expect(html).toContain("data-handoff-start");
      expect(html).toContain("Hand off to Pro · cx");
      expect(html).toContain(`>${hint}<`);
      // Right before the resume controls.
      expect(html.indexOf("Hand off to")).toBeLessThan(html.indexOf("Resume"));
    });
  }

  it("shows the preparing text", () => {
    const html = renderToStaticMarkup(
      createElement(UsageLimitNotice, {
        limit: {},
        onHandOff: noop,
        handOffPreparing: true,
      }),
    );
    expect(html).toContain("Writing brief…");
    expect(html).toContain('aria-busy="true"');
  });
});

describe("HandedOffNotice", () => {
  it("words a picker switch as continued in / continued from", () => {
    const to = renderToStaticMarkup(
      createElement(HandedOffNotice, { link: link("switch"), direction: "to" }),
    );
    expect(to).toContain("Continued in “Fix the sidebar”");
    const from = renderToStaticMarkup(
      createElement(HandedOffNotice, { link: link("switch"), direction: "from" }),
    );
    expect(from).toContain("Continued from “Fix the sidebar”");
  });

  it("says where the work moved, with the reason", () => {
    const limit = renderToStaticMarkup(
      createElement(HandedOffNotice, { link: link("limit"), direction: "to" }),
    );
    expect(limit).toContain("data-handed-off-to");
    expect(limit).not.toContain("data-handed-off-from");
    expect(limit).toContain("Work moved to “Fix the sidebar”");
    expect(limit).toContain("usage limit");
    const longHtml = renderToStaticMarkup(
      createElement(HandedOffNotice, { link: link("long"), direction: "to" }),
    );
    expect(longHtml).toContain("long thread");
  });

  it("says where the work came from, with the reason", () => {
    const limit = renderToStaticMarkup(
      createElement(HandedOffNotice, {
        link: link("limit"),
        direction: "from",
      }),
    );
    expect(limit).toContain("data-handed-off-from");
    expect(limit).not.toContain("data-handed-off-to");
    expect(limit).toContain("Continues from “Fix the sidebar”");
    expect(limit).toContain("usage limit");
    const longHtml = renderToStaticMarkup(
      createElement(HandedOffNotice, { link: link("long"), direction: "from" }),
    );
    expect(longHtml).toContain("long thread");
  });

  it("shows Open only with onOpen, and truncates the title", () => {
    for (const direction of ["to", "from"] as const) {
      const without = renderToStaticMarkup(
        createElement(HandedOffNotice, { link: link("long"), direction }),
      );
      expect(without).not.toContain("data-handed-off-open");
      expect(without).toMatch(/class="[^"]*min-w-0[^"]*truncate/);
      const html = renderToStaticMarkup(
        createElement(HandedOffNotice, {
          link: link("long"),
          direction,
          onOpen: noop,
        }),
      );
      expect(html).toContain("data-handed-off-open");
      expect(html).toContain(">Open</button>");
    }
  });
});

describe("UsageLimitNotice continue in another harness (slot 11b)", () => {
  const limit = { message: "Usage limit reached", resetsAt: null } as never;

  it("names the other harness on the button", () => {
    const html = renderToStaticMarkup(
      createElement(UsageLimitNotice, {
        limit,
        onHandOff: noop,
        handOffContinueIn: "Codex",
      }),
    );
    expect(html).toContain("Continue in Codex");
    expect(html).toContain('data-continue-in="Codex"');
  });

  it("keeps the account handoff label otherwise", () => {
    const html = renderToStaticMarkup(
      createElement(UsageLimitNotice, {
        limit,
        onHandOff: noop,
        handOffTarget: "Plus · cx",
      }),
    );
    expect(html).toContain("Hand off to Plus · cx");
    expect(html).not.toContain("data-continue-in");
  });
});
