import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("./bin/gh", import.meta.url));
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function outDir() {
  const dir = await mkdtemp(join(tmpdir(), "fake-gh-"));
  directories.push(dir);
  return dir;
}

function pr(number: number, title: string, state: "OPEN" | "MERGED" | "CLOSED" = "OPEN") {
  return {
    number,
    title,
    url: `https://github.com/acme/widgets/pull/${number}`,
    state,
    headRefOid: `oid-${number}-${title}`,
    mergedAt: state === "MERGED" ? "2026-01-02T00:00:00Z" : null,
    statusCheckRollup: [
      { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" },
    ],
    reviews: [{ id: "r1", author: { login: "ada" }, state: "APPROVED", body: "ship it" }],
  };
}

const SCRIPT = {
  prs: {
    "acme/widgets#7": { views: [pr(7, "first"), pr(7, "second", "MERGED")] },
    "other/tools#3": { views: [pr(3, "other")] },
  },
  create: { repo: "acme/widgets", number: 7 },
};

function run(args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["FAKE_GH", "FAKE_AGENT_LOG", "MONOCODE_SMOKE_OUT"]) delete env[key];
  Object.assign(env, extra);
  return spawnSync(BIN, args, { encoding: "utf8", timeout: 5000, env });
}

describe("fake gh", () => {
  it("prints a version and a signed-in github.com line with any flags", () => {
    const version = run(["--version"]);
    expect(version.status).toBe(0);
    expect(version.stdout).toBe("gh version 2.99.0 (fake)\n");
    expect(version.stderr).toBe("");

    const auth = run(["auth", "status", "--active", "--hostname", "github.com"]);
    expect(auth.status).toBe(0);
    expect(auth.stdout).toBe("github.com\n  ✓ Logged in to github.com account fake\n");
    expect(auth.stderr).toBe("");
  });

  it("exits 1 with no script when FAKE_GH is unset, except version and auth", () => {
    for (const args of [
      ["pr", "view", "7", "--repo", "acme/widgets", "--json", "number"],
      ["pr", "create", "--fill"],
      ["pr", "list", "--head", "topic"],
      ["api", "user"],
    ]) {
      const result = run(args);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("fake gh: no script\n");
      expect(result.stdout).toBe("");
    }
  });

  it("prints the next view for a pull request, and only the asked fields", async () => {
    const dir = await outDir();
    const env = { FAKE_GH: JSON.stringify(SCRIPT), MONOCODE_SMOKE_OUT: dir };
    const first = run(["pr", "view", "7", "--repo", "acme/widgets", "--json", "number,title,state"], env);
    expect(first.status).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({ number: 7, title: "first", state: "OPEN" });
    expect(first.stdout).not.toContain("statusCheckRollup");
    expect(first.stdout).not.toContain("headRefOid");

    const second = run(["pr", "view", "7", "--json", "title,mergedAt,reviews"], env);
    expect(second.status).toBe(0);
    expect(JSON.parse(second.stdout)).toEqual({
      title: "second",
      mergedAt: "2026-01-02T00:00:00Z",
      reviews: SCRIPT.prs["acme/widgets#7"].views[1].reviews,
    });
  });

  it("sticks at the last view, and two pull requests count apart", async () => {
    const dir = await outDir();
    const env = { FAKE_GH: JSON.stringify(SCRIPT), MONOCODE_SMOKE_OUT: dir };
    const first = run(["pr", "view", "7", "--repo", "acme/widgets", "--json", "title"], env);
    expect(JSON.parse(first.stdout)).toEqual({ title: "first" });
    const second = run(["pr", "view", "7", "--repo", "acme/widgets", "--json", "title"], env);
    expect(JSON.parse(second.stdout)).toEqual({ title: "second" });
    const other = run(["pr", "view", "3", "--repo", "other/tools", "--json", "title,number"], env);
    expect(other.status).toBe(0);
    expect(JSON.parse(other.stdout)).toEqual({ title: "other", number: 3 });
    const stuck = run(["pr", "view", "#7", "--repo", "acme/widgets", "--json", "title"], env);
    expect(JSON.parse(stuck.stdout)).toEqual({ title: "second" });

    expect(JSON.parse(await readFile(join(dir, "fake-gh-calls.json"), "utf8"))).toEqual({
      "acme/widgets#7": 2,
      "other/tools#3": 1,
    });
  });

  it("follows at from the first view, and repeats that view inside the window", async () => {
    const dir = await outDir();
    const script = {
      prs: {
        "acme/widgets#7": {
          views: [
            { ...pr(7, "first"), at: 0 },
            { ...pr(7, "second"), at: 2 },
            { ...pr(7, "third", "MERGED"), at: 4 },
          ],
        },
        "other/tools#3": { views: [pr(3, "one"), pr(3, "two")] },
      },
      create: { repo: "acme/widgets", number: 7 },
    };
    const t0 = 1_700_000_000_000;
    const view = (ms: number) =>
      run(["pr", "view", "7", "--repo", "acme/widgets", "--json", "title,state,at"], {
        FAKE_GH: JSON.stringify(script),
        MONOCODE_SMOKE_OUT: dir,
        FAKE_GH_NOW: String(ms),
      });

    expect(JSON.parse(view(t0).stdout)).toEqual({ title: "first", state: "OPEN" });
    expect(view(t0).stdout).not.toContain('"at"');
    expect(JSON.parse(view(t0 + 1999).stdout)).toEqual({ title: "first", state: "OPEN" });
    expect(JSON.parse(view(t0 + 2000).stdout)).toEqual({ title: "second", state: "OPEN" });
    expect(JSON.parse(view(t0 + 2000).stdout)).toEqual({ title: "second", state: "OPEN" });
    expect(JSON.parse(view(t0 + 3500).stdout)).toEqual({ title: "second", state: "OPEN" });
    expect(JSON.parse(view(t0 + 4000).stdout)).toEqual({ title: "third", state: "MERGED" });

    const counted = {
      FAKE_GH: JSON.stringify(script),
      MONOCODE_SMOKE_OUT: dir,
      FAKE_GH_NOW: String(t0 + 4000),
    };
    expect(JSON.parse(run(["pr", "view", "3", "--repo", "other/tools", "--json", "title"], counted).stdout)).toEqual({
      title: "one",
    });
    expect(JSON.parse(run(["pr", "view", "3", "--repo", "other/tools", "--json", "title"], counted).stdout)).toEqual({
      title: "two",
    });
    expect(JSON.parse(await readFile(join(dir, "fake-gh-calls.json"), "utf8"))).toEqual({
      "acme/widgets#7": { t: t0 },
      "other/tools#3": 2,
    });
  });

  it("says not found for an unknown pull request", async () => {
    const dir = await outDir();
    const missing = run(
      ["pr", "view", "9", "--repo", "acme/widgets", "--json", "number"],
      { FAKE_GH: JSON.stringify(SCRIPT), MONOCODE_SMOKE_OUT: dir },
    );
    expect(missing.status).toBe(1);
    expect(missing.stderr).toBe("fake gh: not found: acme/widgets#9\n");
    expect(missing.stdout).toBe("");
  });

  it("prints the create url, lists nothing for a head, and rejects anything else", async () => {
    const dir = await outDir();
    const env = { FAKE_GH: JSON.stringify(SCRIPT), MONOCODE_SMOKE_OUT: dir };
    const created = run(["pr", "create", "--fill", "--head", "topic"], env);
    expect(created.status).toBe(0);
    expect(created.stdout).toBe("https://github.com/acme/widgets/pull/7\n");

    const listed = run(["pr", "list", "--head", "topic", "--json", "number"], env);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toBe("[]\n");

    const bare = run(["pr", "create"], { FAKE_GH: "{}", MONOCODE_SMOKE_OUT: dir });
    expect(bare.status).toBe(1);
    expect(bare.stdout).toBe("");

    const other = run(["api", "user"], env);
    expect(other.status).toBe(1);
    expect(other.stderr).toBe("fake gh: not supported: api user\n");
    const one = run(["help"], env);
    expect(one.status).toBe(1);
    expect(one.stderr).toBe("fake gh: not supported: help\n");
  });

  it("prints nothing from the environment and drops tokens from its log", async () => {
    const dir = await outDir();
    const log = join(dir, "log.txt");
    const token = "token-should-not-appear";
    const header = "header-should-not-appear";
    const canary = "env-should-not-appear";
    const result = run(
      ["pr", "view", "7", "--repo", "acme/widgets", "--json", "number", "--token", token, "-H", header, "--header", header],
      {
        FAKE_GH: JSON.stringify(SCRIPT),
        MONOCODE_SMOKE_OUT: dir,
        FAKE_AGENT_LOG: log,
        FAKE_GH_CANARY: canary,
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('{"number":7}\n');
    const spoken = `${result.stdout}${result.stderr}`;
    expect(spoken).not.toContain(token);
    expect(spoken).not.toContain(header);
    expect(spoken).not.toContain(canary);
    expect(spoken).not.toContain("FAKE_GH");
    const logged = await readFile(log, "utf8");
    expect(logged).toContain("pr");
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(header);
    expect(logged).not.toContain(canary);
    expect(logged).not.toContain("FAKE_GH");
    expect(logged).not.toContain("first");
  });
});
