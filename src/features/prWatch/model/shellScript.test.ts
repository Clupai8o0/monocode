import { expect, it } from "vitest";
import { shellCommands } from "./shellScript";

it("splits a script into its commands and their words", () => {
  expect(shellCommands("cd repo && git push; gh pr view 5 | cat")).toEqual([
    ["cd", "repo"],
    ["git", "push"],
    ["gh", "pr", "view", "5"],
    ["cat"],
  ]);
  expect(shellCommands('git commit -m "a && b" \'c; d\'')).toEqual([
    ["git", "commit", "-m", "a && b", "c; d"],
  ]);
  expect(shellCommands("echo a\\ b 2>&1 &\necho c")).toEqual([
    ["echo", "a b", "2>&1"],
    ["echo", "c"],
  ]);
});

it("counts substitutions as commands and skips heredoc bodies and comments", () => {
  expect(shellCommands('X="$(git rev-parse HEAD)" # note; rm -rf x')).toEqual([
    ["git", "rev-parse", "HEAD"],
    ["X=\u0001"],
  ]);
  expect(shellCommands("cat <<EOF >out.txt\nrm -rf x\nEOF\necho done")).toEqual([
    ["cat", ">out.txt"],
    ["echo", "done"],
  ]);
  expect(shellCommands("(cd a; ls)")).toEqual([["cd", "a"], ["ls"]]);
});

it("gives null for a script it cannot read to the end", () => {
  for (const script of [
    'echo "open',
    "echo 'open",
    "cat <<EOF\nno end",
    "echo $(date",
    "echo `date",
    "echo done)",
    "f() { echo; }",
    "echo \\",
  ]) {
    expect(shellCommands(script), script).toBeNull();
  }
});
