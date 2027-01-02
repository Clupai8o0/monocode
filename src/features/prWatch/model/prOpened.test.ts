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
  it("unwraps the shell a command was launched through", () => {
    expect(openedPr("/bin/zsh -lc 'gh pr create --fill'", output)).toEqual(pr);
    expect(openedPr('bash -lc "cd repo && gh pr create --fill"', output)).toEqual(pr);
    expect(openedPr("/bin/zsh -lc 'gh pr view 12'", output)).toBeNull();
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
