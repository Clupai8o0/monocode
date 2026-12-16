import { ChildProcess, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { runVerifyCommand } from "./orchestration-verify";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

describe("engine verify runner", () => {
  it.each(["stdout", "stderr"] as const)("redacts a split %s assignment across an unrelated warning", async (stream) => {
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
    vi.mocked(spawn).mockReturnValueOnce(child);
    const pending = runVerifyCommand(process.cwd(), "fixture", {}, new AbortController().signal);
    child[stream].write("TOKEN=");
    child[stream === "stdout" ? "stderr" : "stdout"].write("warning\n");
    child[stream].write("fixture-value\n");
    child.emit("close", 0);
    const { output } = await pending;
    expect(output.includes("fixture-value")).toBe(false);
    expect(output).toContain("warning");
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
