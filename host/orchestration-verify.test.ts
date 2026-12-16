import { ChildProcess, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { runVerifyCommand } from "./orchestration-verify";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

async function fixtureOutput(...writes: ["stdout" | "stderr", string][]) {
  const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
  vi.mocked(spawn).mockReturnValueOnce(child);
  const pending = runVerifyCommand(process.cwd(), "fixture", {}, new AbortController().signal);
  for (const [stream, text] of writes) child[stream].write(text);
  child.emit("close", 0);
  return (await pending).output;
}

describe("engine verify runner", () => {
  it.each(["stdout", "stderr"] as const)("masks a value starting on %s and continuing on the other pipe", async (stream) => {
    const output = await fixtureOutput(
      [stream, "TOKEN=first"],
      [stream === "stdout" ? "stderr" : "stdout", "second\nDone\n"],
    );
    expect(output).toBe("«redacted»\nDone\n");
  });

  it("compacts a long token before keeping the newest 8000 characters", async () => {
    const output = await fixtureOutput(
      ["stdout", "x".repeat(9000) + "\ncheck failed\nTOKEN=" + "y".repeat(8300)],
      ["stdout", "\nDone\n"],
    );
    expect(output).toHaveLength(8000);
    expect(output.endsWith("\ncheck failed\n«redacted»\nDone\n")).toBe(true);
  });

  it("redacts a name on stdout and a value on stderr before truncating", async () => {
    const output = await fixtureOutput(
      ["stdout", "TOKEN="],
      ["stderr", "fixture-boundary\n" + "x".repeat(7982)],
    );
    expect(output.includes("fixture-boundary")).toBe(false);
    expect(output.endsWith("x".repeat(7982))).toBe(true);
  });

  it("keeps a late stderr failure before the final stdout message in a long run", async () => {
    const output = await fixtureOutput(
      ["stdout", "x".repeat(9000) + "\n"],
      ["stderr", "check failed\n"],
      ["stdout", "Done\n"],
    );
    expect(output).toHaveLength(8000);
    expect(output.endsWith("check failed\nDone\n")).toBe(true);
  });

  it.each(["stdout", "stderr"] as const)("unions overlapping %s and merged assignments around a warning", async (stream) => {
    const output = await fixtureOutput(
      [stream, "TOKEN="],
      [stream === "stdout" ? "stderr" : "stdout", "first warning\n"],
      [stream, "fixture-value\n"],
    );
    // The merge sees TOKEN=first, while the original pipe sees TOKEN=fixture-value.
    expect(output).toBe("«redacted» warning\n«redacted»\n");
  });

  it("scans the clipped line for assignments continued on the other pipe", async () => {
    const output = await fixtureOutput(
      ["stdout", "x".repeat(65_536) + " TOKEN=first"],
      ["stderr", "second\nDone\n"],
    );
    expect(output).toBe("«redacted»\nDone\n");
  });

  it("redacts an assignment joined by dropping a clipped line", async () => {
    const output = await fixtureOutput(
      ["stderr", "x".repeat(65_536)],
      ["stdout", "TOKEN="],
      ["stderr", "\nfixture-value\n"],
    );
    expect(output).toBe("«redacted»\n");
  });

  it("scans the clipped merge before a pipe's mask can hide the assignment name", async () => {
    const output = await fixtureOutput(
      ["stderr", "x".repeat(65_536)],
      ["stdout", "TOKEN="],
      ["stderr", "\nfixture-value"],
      ["stdout", "suffix\nDone\n"],
    );
    expect(output).toBe("«redacted»\nDone\n");
  });

  it("redacts an overlapping assignment starting inside another pipe's value", async () => {
    const output = await fixtureOutput(
      ["stdout", "TOKEN=abc"],
      ["stderr", ";PASSWORD="],
      ["stdout", " my-password\n"],
    );
    expect(output).toBe("«redacted»\n");
  });

  it("hides both values across seeded interleavings at every pair of split points", async () => {
    const stdout = "TOKEN=secretvalue\n";
    const stderr = "PASSWORD= pw123\n";
    let seed = 0x51a7;
    for (let i = 0; i <= stdout.length; i++) {
      for (let j = 0; j <= stderr.length; j++) {
        for (let trial = 0; trial < 4; trial++) {
          const out = [stdout.slice(0, i), stdout.slice(i)];
          const err = [stderr.slice(0, j), stderr.slice(j)];
          const writes: ["stdout" | "stderr", string][] = [];
          while (out.length || err.length) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            if (!err.length || (out.length && seed < 0x80000000)) {
              writes.push(["stdout", out.shift()!]);
            } else {
              writes.push(["stderr", err.shift()!]);
            }
          }
          const output = await fixtureOutput(...writes, ["stdout", "Done\n"]);
          // Only placeholders and line breaks may survive before Done, even for split values.
          expect(output, JSON.stringify(writes)).toMatch(/^«redacted»(?:«redacted»|\n)*Done\n$/);
        }
      }
    }
  });

  it("drops a clipped assignment without losing later output on either pipe", async () => {
    const output = await fixtureOutput(
      ["stdout", "TOKEN=" + "x".repeat(65_536)],
      ["stderr", "warning\n"],
      ["stdout", "fixture-end\nDone\n"],
    );
    expect(output === "warning\nDone\n").toBe(true);
  });

  it("redacts assignments before taking the saved tail, including across writes", async () => {
    const result = await runVerifyCommand(process.cwd(),
      "printf 'TOKEN='; printf 'fixture-boundary\\n%07983d' 0",
      process.env, new AbortController().signal);
    expect(result.exitCode).toBe(0);
    expect(result.output.includes("fixture-boundary")).toBe(false);
    expect(result.output.endsWith("000")).toBe(true);
    expect(result.output.length).toBeLessThanOrEqual(8000);
  });

  it("merges output, keeps its tail and removes app/control credentials", async () => {
    const result = await runVerifyCommand(process.cwd(), `printf '%s' "$KEEP:$MONOCODE_APP_TOKEN:$MONOCODE_CONTROL_OTHER"; printf err >&2`, {
      ...process.env, KEEP: "kept", MONOCODE_APP_TOKEN: "secret", MONOCODE_CONTROL_OTHER: "secret",
    }, new AbortController().signal);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(result.output).toContain("kept::");
    expect(result.output).toContain("err");
    const capped = await runVerifyCommand(process.cwd(), "i=0; while [ $i -lt 9000 ]; do printf x; i=$((i+1)); done; printf TAIL", process.env, new AbortController().signal);
    expect(capped.output).toHaveLength(8000);
    expect(capped.output.endsWith("TAIL")).toBe(true);
  });

  it("times out and kills descendants holding the output pipe", async () => {
    const result = await runVerifyCommand(process.cwd(), "sleep 30 & wait", process.env, new AbortController().signal, 80);
    expect(result.timedOut).toBe(true);
    expect(result.ms).toBeLessThan(3000);
  });

  it("reaps background descendants after the shell exits successfully", async () => {
    const result = await runVerifyCommand(process.cwd(), "sleep 30 & printf done", process.env, new AbortController().signal, 200);
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, output: "done" });
  });

  it("bounds output draining when a detached descendant inherits stdout", async () => {
    const script = 'const c=require("node:child_process").spawn("/bin/sleep",["30"],{detached:true,stdio:"inherit"}); console.log(c.pid); c.unref();';
    const result = await runVerifyCommand(process.cwd(), `'${process.execPath}' -e '${script}'`, process.env, new AbortController().signal, 200);
    const pid = Number(result.output.trim());
    try {
      expect(result.timedOut).toBe(true);
      expect(result.ms).toBeLessThan(3000);
    } finally {
      if (Number.isSafeInteger(pid) && pid > 0) {
        try { process.kill(-pid, "SIGKILL"); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
    }
  }, 1000);

  it("aborts a running group", async () => {
    const abort = new AbortController();
    const pending = runVerifyCommand(process.cwd(), "sleep 30 & wait", process.env, abort.signal);
    setTimeout(() => abort.abort(), 50);
    await expect(pending).rejects.toThrow();
  });
});
