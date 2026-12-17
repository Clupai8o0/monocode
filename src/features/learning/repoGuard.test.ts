import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps course files and source references out of the repository", (context) => {
  const git = spawnSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  if (git.error && "code" in git.error && git.error.code === "ENOENT") {
    return context.skip();
  }
  expect(git.status, git.error?.message ?? git.stderr).toBe(0);

  const forbidden = "roadmap" + ".sh";
  const violations: string[] = [];
  for (const file of git.stdout.split("\0").filter(Boolean)) {
    if (/(^|\/)pack\.json$/.test(file) && !file.startsWith("src/features/learning/model/__fixtures__/")) {
      violations.push(`Course pack in ${file}`);
    }
    if (file.startsWith("src/features/learning/") && file.endsWith(".md")) {
      violations.push(`Course notes in ${file}`);
    }
    // Inspect the link itself, never a target outside this checkout.
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      continue;
    }
    const content = stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file);
    if (content.includes(forbidden)) {
      violations.push(`Course reference in ${file}`);
    }
  }
  expect(violations).toEqual([]);
});
