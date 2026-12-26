import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectSources, type SourceLimits } from "./project-sources";

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"]).toString().trim();
const CANT_OPEN = "This machine can't open that repository. Check its name, or sign in to GitHub there";
const BAD_LINK = "Give a GitHub name like owner/project, or an https or SSH link";
const HELPER = "credential.https://github.com.helper=!gh auth git-credential";

let root: string;
let bin: string;
let work: string;
let opened: string[];
let made: ProjectSources[];

const open = async (cwd: string) => {
  opened.push(cwd);
  return { id: `project-${opened.length}` };
};
const see: SourceLimits = { hides: () => false, hidesRepo: () => false };
const git = (cwd: string, ...args: string[]) => execFileSync(GIT, args, { cwd, stdio: "pipe" }).toString().trim();
const put = (name: string, text: string) => writeFileSync(join(bin, name), text);
const read = (name: string) => existsSync(join(bin, name)) ? readFileSync(join(bin, name), "utf8") : "";

function sources(options: { stallMs?: number; path?: string } = {}) {
  const one = new ProjectSources(open, {
    stallMs: options.stallMs,
    env: () => ({ ...process.env, PATH: options.path ?? `${bin}:/usr/bin:/bin`, SOME_API_KEY: "secret" }),
  });
  made.push(one);
  return one;
}

function script(name: string, body: string) {
  put(name, `#!/bin/sh\nD=\${0%/*}\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/** What the fake git does instead of cloning. `$dest` is the folder asked for. */
const fakeClone = (body: string) => put("clone.sh", `for dest; do :; done\n${body}\n`);
const SLEEPS = `mkdir "$dest"; echo $$ > "$D/pid"; sleep 30`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function ended(one: ProjectSources, device = "phone") {
  await vi.waitFor(() => expect(one.clones(device)[0].state).not.toBe("running"), { timeout: 8_000, interval: 10 });
  return one.clones(device)[0];
}

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "sources-")));
  bin = join(root, "bin");
  work = join(root, "work");
  opened = [];
  made = [];
  for (const folder of [bin, work, join(root, "home")]) mkdirSync(folder);
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "home"));

  const seed = join(root, "seed");
  const bare = join(root, "app.git");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
  git(root, "clone", "-q", "--bare", seed, bare);

  script("git", `echo "$*" >> "$D/git.log"
if [ "$1" = clone ]; then
  env > "$D/git.env"
  if [ -f "$D/clone.sh" ]; then . "$D/clone.sh"; exit; fi
  GIT_ALLOW_PROTOCOL=file:https:ssh exec ${GIT} -c url.${bare}.insteadOf=https://github.com/me/app.git -c protocol.file.allow=always "$@"
fi
exec ${GIT} "$@"`);
  script("gh", `echo "$*" >> "$D/gh.log"
if [ "$1" = auth ]; then exit $(cat "$D/auth" 2>/dev/null || echo 1); fi
cat "$D/list.json" 2>/dev/null
exit $(cat "$D/list-code" 2>/dev/null || echo 0)`);
});

afterEach(async () => {
  for (const one of made) one.stopAll();
  await vi.waitFor(() => {
    for (const one of made) expect(one["jobs"].size).toBe(0);
  }, { timeout: 8_000 });
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("clone", () => {
  it.each([
    ["me/app", "https://github.com/me/app.git"],
    ["https://example.com/a/b/app.git", "https://example.com/a/b/app.git"],
    ["https://example.com:8443/app", "https://example.com:8443/app"],
    ["ssh://git@example.com:2222/a/app.git", "ssh://git@example.com:2222/a/app.git"],
    ["ssh://example.com/app", "ssh://example.com/app"],
    ["git@example.com:a/app.git", "git@example.com:a/app.git"],
    ["https://example.com/Our%20Team/app", "https://example.com/Our%20Team/app"],
  ])("accepts %s", async (from, url) => {
    fakeClone("exit 0");
    const one = sources();
    await one.clone("phone", { from, folder: work }, see);
    expect((await ended(one)).state).toBe("done");
    expect(read("git.log")).toContain(`--progress -- ${url} ${join(work, "app")}`);
  });

  it("refuses every other form", async () => {
    const one = sources();
    const refused = [
      "http://example.com/a/b", "git://example.com/a/b", "file:///tmp/a", "ext::sh -c id", "ext::id", "/tmp/repo",
      "./repo", "../repo", "repo", "-me/app", "me/-app", ".me/app", "--upload-pack=id", "me/app\n", "me /app",
      "https://example.com", "https://example.com/", "https://-host/a", "https://example.com/-a",
      "https://example.com/a?x=1", "https://example.com/a#x", "ssh://-oProxyCommand=id/a", "ssh://-u@host/a",
      "ssh://u:p@host/a", "ssh://host/-a", "git@-host:a", "git@host:-a", "-git@host:a", "git@host::a",
      "https://github.com/me//app.git", "https://github.com/me/x/../app.git", "https://github.com/me/./app",
      "https://github.com/me/a%70p.git", "https://github.com/me/a%2520p", "git@github.com:me//app", "git@github.com:me\\app",
      `me/${"a".repeat(1025)}`, 5, undefined,
    ];
    for (const from of refused) {
      await expect(one.clone("phone", { from, folder: work }, see), String(from)).rejects.toThrow(BAD_LINK);
    }
    for (const from of ["https://u:p@example.com/a", "https://token@github.com/me/app"]) {
      await expect(one.clone("phone", { from, folder: work }, see)).rejects.toThrow("Leave the password out of the link");
    }
    expect(read("git.log")).toBe("");
  });

  it("copies for real, opens the project and keeps the https address", async () => {
    put("auth", "0");
    const one = sources();
    const first = await one.clone("phone", { from: "me/app", folder: work }, see);
    expect(first).toEqual({ id: first.id, name: "app", cwd: join(work, "app"), state: "running" });
    expect(await ended(one)).toMatchObject({ state: "done", projectId: "project-1" });
    expect(opened).toEqual([join(work, "app")]);
    expect(git(join(work, "app"), "config", "--get", "remote.origin.url")).toBe("https://github.com/me/app.git");
    expect(git(join(work, "app"), "remote", "get-url", "origin")).toBe("https://github.com/me/app.git");
    expect(read("git.log")).toContain(HELPER);
    expect(read("gh.log")).toBe("auth status --hostname github.com\n");
    const env = read("git.env");
    expect(env).not.toContain("SOME_API_KEY");
    for (const line of ["GIT_TERMINAL_PROMPT=0", "SSH_ASKPASS_REQUIRE=never", "GH_PROMPT_DISABLED=1", "LC_ALL=C"]) {
      expect(env).toContain(line);
    }
  });

  it("adds the helper only when signed in and only for github.com", async () => {
    fakeClone("exit 0");
    const one = sources();
    await one.clone("phone", { from: "me/app", folder: work }, see);
    await ended(one);
    put("auth", "0");
    for (const [from, name] of [["https://example.com/me/app", "two"], ["git@github.com:me/app", "three"]]) {
      await one.clone("phone", { from, folder: work, name }, see);
      await ended(one);
    }
    expect(read("git.log")).not.toContain("credential");
  });

  it("opens a folder that already holds the repository, and refuses another one", async () => {
    const dest = join(work, "app");
    mkdirSync(dest);
    const one = sources();
    await expect(one.clone("phone", { from: "me/app", folder: work }, see)).rejects.toThrow("There is already a folder called app");
    git(dest, "init", "-q");
    git(dest, "remote", "add", "origin", "git@GitHub.com:Me/App.git");
    // A copy that broke off has the address, but no commit yet, or no files.
    await expect(one.clone("phone", { from: "me/app", folder: work }, see)).rejects.toThrow("There is already a folder called app");
    writeFileSync(join(dest, "note.txt"), "hello");
    git(dest, "add", ".");
    git(dest, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one");
    rmSync(join(dest, ".git", "index"));
    await expect(one.clone("phone", { from: "me/app", folder: work }, see)).rejects.toThrow("There is already a folder called app");
    git(dest, "reset", "-q");
    for (const from of ["me/app", "https://github.com/me/app", "ssh://git@github.com/me/app.git"]) {
      expect(await one.clone("phone", { from, folder: work }, see)).toMatchObject({ state: "done", cwd: dest });
    }
    await expect(one.clone("phone", { from: "me/other", folder: work, name: "app" }, see))
      .rejects.toThrow("There is already a folder called app");
    await expect(one.clone("phone", { from: "me/app", folder: work }, { ...see, hidesRepo: () => true }))
      .rejects.toThrow(CANT_OPEN);
  });

  it("answers hidden things like missing ones", async () => {
    const one = sources();
    const hidden = join(work, "secret");
    mkdirSync(hidden);
    const limits: SourceLimits = { hides: (folder) => folder.startsWith(hidden), hidesRepo: (name) => name.endsWith("me/secret") };
    const missing = "Folder not found on this machine";
    await expect(one.clone("phone", { from: "me/app", folder: hidden }, limits)).rejects.toThrow(missing);
    await expect(one.clone("phone", { from: "me/app", folder: join(work, "nowhere") }, limits)).rejects.toThrow(missing);
    await expect(one.clone("phone", { from: "me/app", folder: work, name: "secret" }, limits))
      .rejects.toThrow("There is already a folder called secret");
    for (const from of ["me/secret", "git@example.com:x/me/secret.git"]) {
      await expect(one.clone("phone", { from, folder: work, name: "other" }, limits)).rejects.toThrow(CANT_OPEN);
    }
    await expect(one.create({ folder: hidden, name: "a" }, limits)).rejects.toThrow(missing);
    await expect(one.create({ folder: work, name: "secret-two" }, limits))
      .rejects.toThrow("There is already a folder called secret-two");
    for (const name of ["..", "a/b", "a.", "a ", "-a", ""]) {
      await expect(one.clone("phone", { from: "me/app", folder: work, name }, see)).rejects.toThrow("Choose another folder name");
    }
  });

  it("says why a copy failed", async () => {
    const reach = "This machine couldn't reach that server";
    const cases = [
      ["remote: Repository not found.\nfatal: repository 'https://x/' not found", CANT_OPEN],
      ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", CANT_OPEN],
      ["git@x: Permission denied (publickey).\nfatal: Could not read from remote repository.", CANT_OPEN],
      ["fatal: unable to access 'https://x/': The requested URL returned error: 403", CANT_OPEN],
      ["Host key verification failed.\nPlease make sure you have the correct access rights", "This machine doesn't know that server yet. Connect to it once in a terminal there"],
      ["fatal: unable to access 'https://x/': Could not resolve host: x", reach],
      ["ssh: connect to host x port 22: Connection refused\nPlease make sure you have the correct access rights", reach],
      ["fatal: write error: No space left on device", "This machine's disk is full"],
      ["fatal: first\nfatal: bad thing at https://u:p@x/a", "bad thing at https://x/a"],
      ["something odd", "Copying the project failed"],
    ];
    fakeClone(`cat "$D/stderr" >&2; exit 128`);
    const one = sources();
    for (const [said, error] of cases) {
      put("stderr", `${said}\n`);
      await one.clone("phone", { from: "me/app", folder: work }, see);
      expect(await ended(one), said).toMatchObject({ state: "failed", error });
    }
    expect(opened).toEqual([]);
  });

  it("reads how much has arrived, and it never goes down", async () => {
    fakeClone(`printf 'Receiving objects:  10%%\\rReceiving objects:  42%%\\r' >&2
printf 'Receiving objects:   7%%\\r' >&2; sleep 30`);
    const one = sources();
    await one.clone("phone", { from: "me/app", folder: work }, see);
    await vi.waitFor(() => expect(one.clones("phone")[0].percent).toBe(42), { timeout: 5_000 });
  });

  it("stops a copy that goes quiet", async () => {
    fakeClone(SLEEPS);
    const one = sources({ stallMs: 500 });
    await one.clone("phone", { from: "me/app", folder: work }, see);
    expect(await ended(one)).toMatchObject({ state: "failed", error: "The server stopped answering" });
    expect(existsSync(join(work, "app"))).toBe(false);
  });

  it("lets only its own device see and stop it, then removes it", async () => {
    fakeClone(SLEEPS);
    const one = sources();
    const { id } = await one.clone("phone", { from: "me/app", folder: work }, see);
    await vi.waitFor(() => expect(read("pid")).not.toBe(""), { timeout: 5_000 });
    expect(one.clones("other")).toEqual([]);
    // A stop of the engine would cut it off, so it is counted until it is gone.
    expect(one.runningCount).toBe(1);
    await expect(one.stop("other", id)).rejects.toThrow("This copy is already gone");
    await one.stop("phone", id);
    expect(one.runningCount).toBe(0);
    expect(alive(Number(read("pid")))).toBe(false);
    expect(existsSync(join(work, "app"))).toBe(false);
    expect(one.clones("phone")).toEqual([]);
    await expect(one.stop("phone", id)).rejects.toThrow("This copy is already gone");
  });

  it("removes a copy that finished just as it was stopped", async () => {
    fakeClone(`mkdir "$dest"; trap 'exit 0' TERM; echo $$ > "$D/pid"; sleep 30 & wait`);
    const one = sources();
    const { id } = await one.clone("phone", { from: "me/app", folder: work }, see);
    await vi.waitFor(() => expect(read("pid")).not.toBe(""), { timeout: 5_000 });
    await one.stop("phone", id);
    expect(existsSync(join(work, "app"))).toBe(false);
    expect(opened).toEqual([]);
  });

  it("removes a copy without its files, but no folder that someone else made", async () => {
    const one = sources();
    fakeClone(`mkdir "$dest"; echo "fatal: cannot create file: No space left on device
warning: Clone succeeded, but checkout failed." >&2; exit 128`);
    await one.clone("phone", { from: "me/app", folder: work }, see);
    expect(await ended(one)).toMatchObject({ state: "failed", error: "This machine's disk is full" });
    expect(existsSync(join(work, "app"))).toBe(false);
    fakeClone(`mkdir "$dest"; kill -9 $$`);
    await one.clone("phone", { from: "me/app", folder: work }, see);
    expect((await ended(one)).state).toBe("failed");
    expect(existsSync(join(work, "app"))).toBe(false);
    fakeClone(`mkdir "$dest"; echo "fatal: destination path '$dest' already exists and is not an empty directory." >&2; exit 128`);
    await one.clone("phone", { from: "me/app", folder: work }, see);
    expect((await ended(one)).state).toBe("failed");
    expect(existsSync(join(work, "app"))).toBe(true);
  });

  it("forces a copy that will not stop", async () => {
    fakeClone(`trap '' TERM; mkdir "$dest"; echo $$ > "$D/pid"; sleep 30`);
    const one = sources();
    const { id } = await one.clone("phone", { from: "me/app", folder: work }, see);
    await vi.waitFor(() => expect(read("pid")).not.toBe(""), { timeout: 5_000 });
    await one.stop("phone", id);
    expect(alive(Number(read("pid")))).toBe(false);
    expect(existsSync(join(work, "app"))).toBe(false);
  }, 12_000);

  it("runs at most three at once, and one per folder", async () => {
    fakeClone("sleep 30");
    const one = sources();
    const start = (device: string, name: string) => one.clone(device, { from: "me/app", folder: work, name }, see);
    await start("a", "one");
    await expect(start("b", "one")).rejects.toThrow("This one is being copied already");
    await start("b", "two");
    await start("a", "three");
    await expect(start("c", "four")).rejects.toThrow("Three projects are being copied already. Wait for one");
    expect(one.clones("a").map((copy) => copy.name)).toEqual(["three", "one"]);
  });
});

describe("sources", () => {
  const folder = (path: string) => {
    mkdirSync(path, { recursive: true });
    git(path, "init", "-q", "-b", "main");
    return path;
  };

  it("picks where most projects are, without worktrees or hidden ones", async () => {
    const one = sources();
    expect((await one.sources([], () => see)).folder).toBe(join(root, "home"));
    mkdirSync(join(root, "home/projects"));
    expect((await one.sources([], () => see)).folder).toBe(join(root, "home/projects"));
    mkdirSync(join(root, "home/Documents/projects"), { recursive: true });
    expect((await one.sources([], () => see)).folder).toBe(join(root, "home/Documents/projects"));

    const first = folder(join(root, "x/first"));
    const hidden = [folder(join(root, "h/one")), folder(join(root, "h/two"))];
    const main = folder(join(root, "y/main"));
    git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
    const trees = ["a", "b"].map((name) => {
      git(main, "worktree", "add", "-q", "-b", name, join(root, "trees", name));
      return join(root, "trees", name);
    });
    const limits = { ...see, hides: (path: string) => path.startsWith(join(root, "h")) };
    expect((await one.sources([first, main, ...trees, ...hidden], () => limits)).folder).toBe(join(root, "x"));
  });

  it("lists repositories newest first, once for askers at the same time", async () => {
    put("list.json", JSON.stringify([
      { nameWithOwner: "me/old", description: "", isPrivate: false, pushedAt: "2025-01-01T00:00:00Z" },
      { nameWithOwner: "me/secret", description: "no", isPrivate: true, pushedAt: "2026-02-01T00:00:00Z" },
      { nameWithOwner: "me/new", description: "New", isPrivate: true, pushedAt: "2026-01-01T00:00:00Z" },
    ]));
    const one = sources();
    const limits = { ...see, hidesRepo: (name: string) => name === "me/secret" };
    let now = see;
    const waiting = one.sources([], () => now);
    now = { ...see, hidesRepo: () => true };
    expect((await waiting).repos).toEqual([]);
    const [answer] = await Promise.all([one.sources([], () => limits), one.sources([], () => limits)]);
    await one.sources([], () => limits);
    expect(answer.github).toBe("ready");
    expect(answer.repos).toEqual([
      { name: "me/new", description: "New", private: true, pushedAt: "2026-01-01T00:00:00Z" },
      { name: "me/old", private: false, pushedAt: "2025-01-01T00:00:00Z" },
    ]);
    expect(read("gh.log").trim().split("\n")).toHaveLength(1);
  });

  it.each([["4", "signedOut"], ["1", "failed"]])("answers %s from gh as %s", async (code, github) => {
    put("list-code", code);
    expect(await sources().sources([], () => see)).toMatchObject({ github, repos: [] });
  });

  it("says when gh is missing", async () => {
    expect(await sources({ path: work }).sources([], () => see)).toMatchObject({ github: "missing", repos: [] });
  });
});

describe("create", () => {
  it("makes an empty project once", async () => {
    const one = sources();
    const making = one.create({ folder: work, name: "New one" }, see);
    // An update would leave a folder that is no project yet, so it counts as work until it is done.
    expect(one.runningCount).toBe(1);
    expect(await making).toEqual({ id: "project-1" });
    expect(one.runningCount).toBe(0);
    expect(git(join(work, "New one"), "symbolic-ref", "--short", "HEAD")).toBe("main");
    await expect(one.create({ folder: work, name: "New one" }, see)).rejects.toThrow("There is already a folder called New one");
    expect(one.runningCount).toBe(0);
  });

  it("removes the folder when git can't start it", async () => {
    script("git", "exit 1");
    await expect(sources().create({ folder: work, name: "a" }, see)).rejects.toThrow("Couldn't make the project");
    expect(existsSync(join(work, "a"))).toBe(false);
    expect(opened).toEqual([]);
  });
});
