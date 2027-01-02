import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HarnessEvent } from "../../../integrations/harness";
import type { LinkedWorkItem } from "../../sessions/model/session";
import {
  openedPr,
  pullRequestToAutoLink,
  shouldAutoLink,
} from "./prOpened";

const output = "https://github.com/acme/widgets/pull/12";
const pr: LinkedWorkItem = {
  kind: "pr",
  repo: "acme/widgets",
  number: 12,
  url: "https://github.com/acme/widgets/pull/12",
};

describe("openedPr", () => {
  it("reads a pull request from gh pr create, after a cd, and after an assignment", () => {
    const assigned = `${["GH", "TOKEN"].join("_")}=${"x"} gh pr create`;
    expect(openedPr("gh pr create --fill", output)).toEqual(pr);
    expect(openedPr("cd repo && gh pr create -t x -b y", output)).toEqual(pr);
    expect(openedPr(assigned, output)).toEqual(pr);
    expect(openedPr("gh pr new --fill", output)).toEqual(pr);
    expect(openedPr("cd repo\ngh pr create --fill", output)).toEqual(pr);
    expect(openedPr("false || gh pr create --fill", output)).toEqual(pr);
    expect(openedPr("cd repo; gh pr create --fill", output)).toEqual(pr);
  });

  it("ignores the same words inside quotes", () => {
    expect(openedPr('echo "gh pr create"', output)).toBeNull();
    expect(openedPr('git commit -m "gh pr create later"', output)).toBeNull();
    expect(openedPr('git commit -m "wip && gh pr create"', output)).toBeNull();
  });

  it("ignores help, dry-run and web", () => {
    for (const flag of ["--help", "-h", "--dry-run", "--web"]) {
      expect(openedPr(`gh pr create ${flag}`, output)).toBeNull();
    }
  });

  it("uses the last pull request url and ignores anything else", () => {
    expect(
      openedPr(
        "gh pr create --fill",
        "https://github.com/acme/widgets/pull/3\nhttps://github.com/acme/widgets/pull/12?diff=split",
      ),
    ).toEqual(pr);
    expect(openedPr("gh pr create --fill", "opened nothing")).toBeNull();
    expect(
      openedPr("gh pr create --fill", "https://github.com/acme/widgets/issues/12"),
    ).toBeNull();
    expect(openedPr(undefined, output)).toBeNull();
    expect(openedPr("gh pr create --fill", undefined)).toBeNull();
  });

  it("ignores other gh commands even when they print a pull request url", () => {
    for (const command of ["gh pr view", "gh pr list", "gh pr checks"]) {
      expect(openedPr(`${command} 12`, output)).toBeNull();
    }
  });
});

describe("shouldAutoLink", () => {
  it("links only when the chat has no work item and a command opened a pull request", () => {
    expect(shouldAutoLink(undefined, pr)).toBe(true);
    expect(shouldAutoLink(pr, pr)).toBe(false);
    expect(
      shouldAutoLink(
        { kind: "issue", repo: pr.repo, number: 4, url: "https://github.com/acme/widgets/issues/4" },
        pr,
      ),
    ).toBe(false);
    expect(shouldAutoLink(undefined, null)).toBe(false);
    expect(
      shouldAutoLink(undefined, {
        kind: "issue",
        repo: pr.repo,
        number: 4,
        url: "https://github.com/acme/widgets/issues/4",
      }),
    ).toBe(false);
  });
});

function updated(
  status: string,
  command: string,
  detail: string | undefined,
  where: "preview" | "title",
): HarnessEvent {
  return {
    type: "tool.updated",
    callId: "call-1",
    status,
    title: where === "title" ? command : "Shell",
    detail,
    preview:
      where === "preview" ? { kind: "shell", title: command } : undefined,
  };
}

describe("pullRequestToAutoLink", () => {
  it("links a completed shell whose command is in the preview or the title", () => {
    expect(pullRequestToAutoLink(updated("completed", "gh pr create --fill", output, "preview"), undefined)).toEqual(pr);
    expect(pullRequestToAutoLink(updated("success", "gh pr create --fill", output, "title"), undefined)).toEqual(pr);
    expect(pullRequestToAutoLink(updated("completed", "gh pr create --fill", output, "preview"), pr)).toBeNull();
    expect(pullRequestToAutoLink(updated("failed", "gh pr create --fill", output, "preview"), undefined)).toBeNull();
    expect(pullRequestToAutoLink(updated("completed", "gh pr view", output, "preview"), undefined)).toBeNull();
    expect(
      pullRequestToAutoLink(
        { type: "tool.started", callId: "call-1", title: "gh pr create --fill" },
        undefined,
      ),
    ).toBeNull();
  });

  it("is called from the live turn and from a turn the desktop is watching", () => {
    const app = readFileSync(new URL("../../../app/App.tsx", import.meta.url), "utf8");
    const watched = readFileSync(
      new URL("../../sessions/runtime/useTurnHooks.ts", import.meta.url),
      "utf8",
    );
    expect(app).toContain("linkOpenedPrRef.current(sessionId, event)");
    expect(app).toContain("onSetHistorySessionLinkedWorkItem(sessionId, opened)");
    expect(watched).toContain("late().linkOpenedPr?.(sessionId, event)");
  });
});
