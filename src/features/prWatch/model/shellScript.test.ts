import { expect, it } from "vitest";
import { shellCommands } from "./shellScript";

/** The words of each command, for the tests that do not care where it ran. */
function words(script: string): string[][] | null {
  return shellCommands(script)?.map((command) => command.words) ?? null;
}

it("splits a script into its commands and their words", () => {
  expect(words("cd repo && git push; gh pr view 5 | cat")).toEqual([
    ["cd", "repo"],
    ["git", "push"],
    ["gh", "pr", "view", "5"],
    ["cat"],
  ]);
  expect(words('git commit -m "a && b" \'c; d\'')).toEqual([
    ["git", "commit", "-m", "a && b", "c; d"],
  ]);
  expect(words("echo a\\ b 2>&1 &\necho c")).toEqual([
    ["echo", "a b", "2>&1"],
    ["echo", "c"],
  ]);
});

it("counts substitutions as commands and skips heredoc bodies and comments", () => {
  expect(words('X="$(git rev-parse HEAD)" # note; rm -rf x')).toEqual([
    ["git", "rev-parse", "HEAD"],
    ["X=\u0001"],
  ]);
  expect(words("cat <<EOF >out.txt\nrm -rf x\nEOF\necho done")).toEqual([
    ["cat", ">out.txt"],
    ["echo", "done"],
  ]);
  expect(words("(cd a; ls)")).toEqual([["cd", "a"], ["ls"]]);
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
    "function open {\n gh pr create --fill\n}\nls",
    "case $x in\n(a) ls;;\nesac",
    "echo $'a\\'; ls #'",
    'echo "${T:-"; ls; echo "}"',
    "(".repeat(20000),
  ]) {
    expect(shellCommands(script), script.slice(0, 40)).toBeNull();
  }
});

it("says which commands had their output captured", () => {
  expect(shellCommands('A=$(one); (two); echo "`three`" "$(four)"; five <(six)')).toEqual([
    { words: ["one"], captured: true },
    { words: ["A=\u0001"], captured: false },
    { words: ["two"], captured: false },
    { words: ["three"], captured: true },
    { words: ["four"], captured: true },
    { words: ["echo", "\u0001", "\u0001"], captured: false },
    { words: ["six"], captured: true },
    { words: ["five", "\u0001"], captured: false },
  ]);
  expect(shellCommands("echo $( (inner) )")).toEqual([
    { words: ["inner"], captured: true },
    { words: ["echo", "\u0001"], captured: false },
  ]);
});

it("reads a plain ${name} inside double quotes", () => {
  expect(words('echo "${TITLE} and ${B:-none}"')).toEqual([["echo", "${TITLE} and ${B:-none}"]]);
});
