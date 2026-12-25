import { describe, expect, it } from "vitest";
import { readOnlyCommand } from "./readOnlyCommand";

describe("commands a plan turn may run", () => {
  it.each([
    "ls -la",
    "cat src/a.ts | head -20",
    "git log --oneline -5",
    "git -C /repo status --short",
    "git diff HEAD~1 -- src",
    "git branch -a",
    "git stash list",
    "cd src && grep -rn \"foo|bar\" . | wc -l",
    "rg -n 'a; b' src 2>/dev/null",
    "find . -name '*.ts' -type f",
    "sed -n 1,40p file.ts",
    "ls missing 2>&1 || echo none",
    "pwd; date +%s",
  ])("%s", (command) => {
    expect(readOnlyCommand(command)).toBe(true);
  });
});

describe("commands a plan turn may not run", () => {
  it.each([
    "rm -rf src",
    "echo hi > file.txt",
    "cat a >> b",
    "ls; touch x",
    "echo $(rm -rf src)",
    "echo `rm -rf src`",
    "cat <(rm x)",
    "find . -name '*.log' -delete",
    "find . -exec rm {} +",
    "sed -i '' s/a/b/ file.ts",
    "sed s/a/b/ file.ts",
    "git checkout main",
    "git branch -D old",
    "git -c core.pager=evil log",
    "git diff --output=x",
    "git stash",
    "sort -o out in",
    "uniq in out",
    "npm test",
    "FOO=1 ls",
    "ls &",
    "echo $'a' ",
    "bash -c 'ls'",
    "echo 'unbalanced",
    "",
    42,
  ])("%s", (command) => {
    expect(readOnlyCommand(command)).toBe(false);
  });
});
