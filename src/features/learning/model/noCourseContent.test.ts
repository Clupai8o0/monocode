import { execFileSync, spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("keeps course packs, course folders and source links out of tracked files", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  const violations = files.filter(file => {
    const parts = file.split("/");
    const name = parts.pop();
    return parts.includes("courses") || (name === "pack.json" && !parts.includes("__fixtures__"));
  });
  // Git searches tracked working files without following symlinks outside the checkout.
  const matches = spawnSync("git", ["grep", "-lzF", "roadmap" + ".sh/", "--"], { encoding: "utf8" });
  expect([0, 1], matches.error?.message ?? matches.stderr).toContain(matches.status);
  expect([...violations, ...matches.stdout.split("\0").filter(Boolean)]).toEqual([]);
});
