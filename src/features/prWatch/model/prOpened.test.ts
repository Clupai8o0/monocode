import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessEvent } from "../../../integrations/harness";
import type { LinkedWorkItem } from "../../sessions/model/session";
import {
  forgetPrCommands,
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

  it("links only when the output names one pull request", () => {
    expect(
      openedPr(
        "gh pr create --fill",
        "Creating pull request\nhttps://github.com/acme/widgets/pull/12\nhttps://github.com/Acme/Widgets/pull/12?diff=split",
      ),
    ).toEqual(pr);
    expect(
      openedPr(
        "gh pr create --fill",
        "https://github.com/acme/widgets/pull/3\nhttps://github.com/acme/widgets/pull/12",
      ),
    ).toBeNull();
    expect(
      openedPr(
        'gh pr create --fill && gh pr comment 3 --body "Superseded"',
        "https://github.com/acme/widgets/pull/12\nhttps://github.com/acme/widgets/pull/3#issuecomment-1",
      ),
    ).toBeNull();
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

describe("openedPr on whole scripts", () => {
  it("never unwraps a launcher itself: the tool event's command is already the script", () => {
    expect(openedPr("/bin/zsh -lc 'gh pr create --fill'", output)).toBeNull();
    expect(openedPr('bash -lc "cd repo && gh pr create --fill"', output)).toBeNull();
    // The loose unwrapper took the text after -c without reading the quotes.
    expect(openedPr("sh -c 'echo gh pr create --fill'", output)).toBeNull();
  });

  it("reads past a heredoc body and never takes commands from inside one", () => {
    const body = [
      "gh pr create --title x --body \"$(cat <<'EOF'",
      'Says "hello"; gh pr view 5',
      "EOF",
      ')"',
    ].join("\n");
    expect(openedPr(body, output)).toEqual(pr);
    expect(openedPr(`${body} --dry-run`, output)).toBeNull();
    expect(
      openedPr(
        ["cat > n.md <<'EOF'", "gh pr create --fill", "EOF", "gh pr view 12 --json url"].join("\n"),
        output,
      ),
    ).toBeNull();
    expect(
      openedPr(["cat > n.md <<-EOF", "\tnotes", "\tEOF", "gh pr create --fill"].join("\n"), output),
    ).toEqual(pr);
  });

  it("gives nothing for a script it cannot read to the end", () => {
    expect(openedPr('gh pr create --title "x', output)).toBeNull();
    expect(openedPr("gh pr create --body \"$(cat <<'EOF'", output)).toBeNull();
    expect(openedPr("gh pr create --fill \\", output)).toBeNull();
    expect(openedPr("case $x in a) gh pr create --fill;; esac", output)).toBeNull();
  });

  it("follows line continuations, escapes and comments", () => {
    expect(openedPr("gh pr create \\\n  --fill", output)).toEqual(pr);
    expect(openedPr("gh pr create \\\n  --dry-run", output)).toBeNull();
    expect(openedPr('echo "a \\" && gh pr create \\" b"', output)).toBeNull();
    expect(openedPr("# note; gh pr create --fill", output)).toBeNull();
    expect(openedPr("git status # then: gh pr create --fill", output)).toBeNull();
    expect(openedPr("gh pr create --fill # --dry-run", output)).toEqual(pr);
    expect(openedPr("gh pr create --fill 2>&1", output)).toEqual(pr);
  });

  it("sees a create behind the usual prefixes and inside a substitution", () => {
    for (const command of [
      "command gh pr create --fill",
      "env GH_PAGER=cat gh pr create --fill",
      "sudo gh pr create --fill",
      "(gh pr create --fill)",
      "{ gh pr create --fill; }",
      "if gh pr create --fill; then echo ok; fi",
      "gh pr create -R acme/widgets --fill",
      "gh pr -R acme/widgets create --fill",
      "gh --repo acme/widgets pr create --fill",
      "gh pr --repo=acme/widgets create --fill",
    ]) {
      expect(openedPr(command, output), command).toEqual(pr);
    }
    for (const command of [
      "command -v gh pr create",
      "gh pr create -w",
      "gh pr create -fw",
      "which gh pr create",
      "gh issue create --fill",
      "gh pr -R acme/widgets view 12",
    ]) {
      expect(openedPr(command, output), command).toBeNull();
    }
  });
});

describe("openedPr when the output may not be the create's", () => {
  it("links nothing when the script runs any other gh command", () => {
    for (const command of [
      "gh pr view 12 --json url || gh pr create --fill",
      "if ! gh pr view 12 --json url; then gh pr create --fill; fi",
      "gh pr create --fill && gh pr view --json url",
      'gh pr create --fill; command gh pr comment 12 --body "x"',
      "gh pr create --fill | gh pr comment 12 -F -",
      "timeout 30 gh pr view 12 --json url || gh pr create --fill",
      "sudo -u me gh pr view 12 --json url || gh pr create --fill",
      "echo ${T:-; gh pr create --fill }",
      "for x in 1; do case $x in\n(a) gh pr create --fill;;\nesac; done",
    ]) {
      expect(openedPr(command, output), command).toBeNull();
    }
    expect(openedPr("gh auth status && git push && gh pr create --fill", output)).toEqual(pr);
  });

  it("links nothing when the create's own output is captured or sent to a file", () => {
    for (const command of [
      "URL=$(gh pr create --fill); cat notes.md",
      'URL="$(gh pr create --fill)"; echo "$URL"',
      "echo `gh pr create --fill`",
      "gh pr create --fill > /tmp/u && cat notes.md",
      "gh pr create --fill >/tmp/u; cat notes.md",
      "gh pr create --fill 1>>log.txt; cat notes.md",
      "gh pr create --fill &> /dev/null; cat notes.md",
      'gh pr create --fill >"/tmp/my file"; cat notes.md',
      "gh pr create --fill>/tmp/u; cat notes.md",
      "{ gh pr create --fill; } > /tmp/u; cat notes.md",
      "(gh pr create --fill) >/tmp/u; cat notes.md",
    ]) {
      expect(openedPr(command, output), command).toBeNull();
    }
    expect(openedPr("gh pr create --fill 2>/dev/null", output)).toEqual(pr);
    expect(openedPr("gh pr create --fill 2>&1 | tee log.txt", output)).toEqual(pr);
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

function started(command: string | undefined, callId = "call-1"): HarnessEvent {
  return { type: "tool.started", callId, title: "Shell", command };
}

function updated(
  status: string,
  detail: string | undefined,
  more: { command?: string; callId?: string; title?: string; preview?: string } = {},
): HarnessEvent {
  return {
    type: "tool.updated",
    callId: more.callId ?? "call-1",
    status,
    title: more.title ?? "Shell",
    detail,
    command: more.command,
    preview: more.preview ? { kind: "shell", title: more.preview } : undefined,
  };
}

describe("pullRequestToAutoLink", () => {
  beforeEach(() => {
    forgetPrCommands();
  });

  it("links a finished shell call by the command on its own event", () => {
    const create = { command: "gh pr create --fill" };
    expect(pullRequestToAutoLink("chat", updated("completed", output, create), undefined)).toEqual(pr);
    expect(pullRequestToAutoLink("chat", updated("success", output, create), undefined)).toEqual(pr);
    expect(pullRequestToAutoLink("chat", updated("completed", output, create), pr)).toBeNull();
    expect(pullRequestToAutoLink("chat", updated("failed", output, create), undefined)).toBeNull();
    expect(
      pullRequestToAutoLink("chat", updated("completed", output, { command: "gh pr view" }), undefined),
    ).toBeNull();
    expect(pullRequestToAutoLink("chat", started("gh pr create --fill"), undefined)).toBeNull();
  });

  it("remembers the command from the call's first event", () => {
    expect(pullRequestToAutoLink("chat", started("gh pr create --fill"), undefined)).toBeNull();
    expect(pullRequestToAutoLink("chat", updated("running", undefined), undefined)).toBeNull();
    expect(pullRequestToAutoLink("chat", updated("completed", output), undefined)).toEqual(pr);
    // A finished call is forgotten: a second end with the same id links nothing.
    expect(pullRequestToAutoLink("chat", updated("completed", output), undefined)).toBeNull();
  });

  it("keeps each chat's and each call's command apart", () => {
    pullRequestToAutoLink("one", started("gh pr create --fill"), undefined);
    pullRequestToAutoLink("two", started("gh pr view 12"), undefined);
    pullRequestToAutoLink("one", started("git status", "call-2"), undefined);
    expect(pullRequestToAutoLink("two", updated("completed", output), undefined)).toBeNull();
    expect(
      pullRequestToAutoLink("one", updated("completed", output, { callId: "call-2" }), undefined),
    ).toBeNull();
    expect(pullRequestToAutoLink("one", updated("completed", output), undefined)).toEqual(pr);
  });

  it("forgets a call that failed, and remembers a command even while the chat has a link", () => {
    pullRequestToAutoLink("chat", started("gh pr create --fill"), pr);
    expect(pullRequestToAutoLink("chat", updated("completed", output), undefined)).toEqual(pr);
    pullRequestToAutoLink("chat", started("gh pr create --fill"), undefined);
    expect(pullRequestToAutoLink("chat", updated("failed", output), undefined)).toBeNull();
    expect(pullRequestToAutoLink("chat", updated("completed", output), undefined)).toBeNull();
  });

  it("starts afresh when a call id is used again", () => {
    pullRequestToAutoLink("chat", started("gh pr create --fill"), undefined);
    // The first call never reported its end; a later call reuses its id without a command.
    pullRequestToAutoLink("chat", started(undefined), undefined);
    expect(pullRequestToAutoLink("chat", updated("completed", output), undefined)).toBeNull();
  });

  it("never reads the title or the preview: they are shortened, and not only shells have them", () => {
    expect(
      pullRequestToAutoLink(
        "chat",
        updated("completed", output, { title: "gh pr create --fill" }),
        undefined,
      ),
    ).toBeNull();
    expect(
      pullRequestToAutoLink(
        "chat",
        updated("completed", output, { preview: "gh pr create --fill" }),
        undefined,
      ),
    ).toBeNull();
  });

  it("holds a bounded number of unfinished calls", () => {
    pullRequestToAutoLink("chat", started("gh pr create --fill", "first"), undefined);
    for (let index = 0; index < 200; index += 1) {
      pullRequestToAutoLink("chat", started("git status", `call-${index}`), undefined);
    }
    expect(
      pullRequestToAutoLink("chat", updated("completed", output, { callId: "first" }), undefined),
    ).toBeNull();
  });

  it("is called from the live turn and from a turn the desktop is watching", () => {
    const app = readFileSync(new URL("../../../app/App.tsx", import.meta.url), "utf8");
    const watched = readFileSync(
      new URL("../../sessions/runtime/useTurnHooks.ts", import.meta.url),
      "utf8",
    );
    expect(app).toContain("linkOpenedPrRef.current(sessionId, event)");
    expect(app).toContain("pullRequestToAutoLink(sessionId, event, current)");
    expect(app).toContain("onSetHistorySessionLinkedWorkItem(sessionId, opened)");
    expect(watched).toContain("late().linkOpenedPr?.(sessionId, event)");
  });
});
