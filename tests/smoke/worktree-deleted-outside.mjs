// Deletes the chat's worktree folder behind the app's back, keeping its branch.
// "remove" goes through git; "rm" leaves git's record of the folder behind,
// after switching branches as an agent might, so the chat's saved branch is old.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { basename } from "node:path";

const [, , project, how] = process.argv;
if (!basename(project).startsWith("monocode-smoke-")) {
  throw new Error("needs a disposable smoke project");
}
const git = (...args) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8" });
const paths = [...git("worktree", "list", "--porcelain").matchAll(/^worktree (.+)$/gm)].map((m) => m[1]);
const folders = paths.filter((path) => path.includes("-worktrees/"));
if (folders.length !== 1) throw new Error(`expected one chat worktree, found ${paths.join(", ")}`);
if (how === "rm") {
  execFileSync("git", ["-C", folders[0], "switch", "-c", "feat/switched"], { stdio: "pipe" });
  rmSync(folders[0], { recursive: true });
} else git("worktree", "remove", "--force", folders[0]);
