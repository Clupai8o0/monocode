import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TERMINAL_QUIET_MS, Terminals, TERMINALS_WORK } from "./terminals";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "monocode-terminal-")));
const place = { projectId: "p", cwd };
const terminals = new Terminals("/bin/sh");
afterEach(() => terminals.closeAll());

/** Reads until `text` is there. */
async function until(id: string, text: string | RegExp, from = 0, device = "phone", on = terminals) {
  let all = "";
  const late = Date.now() + 10_000;
  while (Date.now() < late) {
    const news = await on.read(device, id, from, 1_000);
    all += news.data;
    from = news.next;
    if (typeof text === "string" ? all.includes(text) : text.test(all)) return { all, from };
    if (news.ended) break;
  }
  throw new Error(`Never saw ${text} in ${JSON.stringify(all)}`);
}

describe.runIf(TERMINALS_WORK)("terminals", () => {
  it("counts as in use only while it prints, or is typed into or read", async () => {
    let clock = 1_000_000;
    const own = new Terminals("/bin/sh", () => clock);
    try {
      const { id } = own.open("phone", place, 80, 24);
      expect(own.inUseCount).toBe(1);
      // A command that prints nothing more, so only the clock moves below.
      own.write("phone", id, "echo rea''dy; sleep 30\r");
      const { from } = await until(id, /ready\r?\n/, 0, "phone", own);
      clock += TERMINAL_QUIET_MS;
      // Left open and forgotten: an update no longer waits for it.
      expect(own.inUseCount).toBe(0);
      own.write("phone", id, "typed");
      expect(own.inUseCount).toBe(1);
      await until(id, "typed", from, "phone", own);
      clock += TERMINAL_QUIET_MS;
      expect(own.inUseCount).toBe(0);
      await own.read("phone", id, 0, 0);
      expect(own.inUseCount).toBe(1);
      clock += TERMINAL_QUIET_MS;
      expect(own.inUseCount).toBe(0);
      // The phone opens its page again and gets the same one back.
      expect(own.open("phone", place, 80, 24, true).id).toBe(id);
      expect(own.inUseCount).toBe(1);
      own.close("phone", id);
      expect(own.inUseCount).toBe(0);
    } finally {
      own.closeAll();
    }
  });

  it("runs a shell in the project's folder, in a real terminal of the phone's size", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    terminals.write("phone", id, "pwd; stty size; test -t 0 && echo real$((1+1))\r");
    const { all } = await until(id, "real2");
    expect(all).toContain(cwd);
    expect(all).toContain("30 52");
    expect(all).not.toContain("/dev/tty");
  });

  it("takes a new size while it runs", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    terminals.write("phone", id, "echo up$((1+1))\r");
    const { from } = await until(id, "up2");
    await terminals.resize("phone", id, 100, 20);
    terminals.write("phone", id, "stty size\r");
    await until(id, "20 100", from);
  });

  it("takes a new size while it still starts", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    await terminals.resize("phone", id, 90, 22);
    terminals.write("phone", id, "sleep 0.2; stty size\r");
    await until(id, "22 90");
  });

  it("stops what runs with control-C and goes on", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    terminals.write("phone", id, "echo go; sleep 30\r");
    const { from } = await until(id, /go\r?\n/);
    terminals.write("phone", id, "\x03");
    terminals.write("phone", id, "echo on$((1+1))\r");
    await until(id, "on2", from);
  });

  it("answers a waiting read as soon as there is output", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    terminals.write("phone", id, "echo a$((1+1))\r");
    const { from } = await until(id, /a2\r?\n[^\n]*\$ \r? ?$/);
    const waiting = terminals.read("phone", id, from, 20_000);
    const start = performance.now();
    terminals.write("phone", id, "echo b$((1+1))\r");
    expect((await waiting).data).not.toBe("");
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("says when the shell ended, and can't be typed in after that", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    terminals.write("phone", id, "echo bye$((1+1)); exit\r");
    await until(id, "bye2");
    let from = 0;
    for (;;) {
      const news = await terminals.read("phone", id, from, 5_000);
      from = news.next;
      if (news.ended) break;
    }
    expect(() => terminals.write("phone", id, "x")).toThrow("ended");
    expect(terminals.list("phone")).toEqual([]);
  });

  it("comes back to the newest one that still runs in the same folder", async () => {
    const first = terminals.open("phone", place, 52, 30, true);
    const second = terminals.open("phone", place, 52, 30);
    expect(second.id).not.toBe(first.id);
    expect(second.length).toBe(0);
    terminals.write("phone", second.id, "echo here$((1+1))\r");
    const { from } = await until(second.id, "here2");
    const again = terminals.open("phone", place, 70, 25, true);
    expect(again.id).toBe(second.id);
    // What came before counts as old, so a screen doesn't answer it again.
    expect(again.length).toBeGreaterThanOrEqual(from);
    terminals.write("phone", second.id, "sleep 0.2; stty size\r");
    await until(second.id, "25 70", from);

    expect(terminals.open("other", place, 52, 30, true).id).not.toBe(second.id);
    expect(terminals.open("phone", { ...place, projectId: "q" }, 52, 30, true).id).not.toBe(second.id);
    terminals.write("phone", second.id, "exit\r");
    while (terminals.find("phone", second.id).ended === false) await new Promise((done) => setTimeout(done, 20));
    expect(terminals.open("phone", place, 52, 30, true).id).toBe(first.id);
  });

  it("is only there for the phone that opened it", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    expect(terminals.list("other")).toEqual([]);
    expect(() => terminals.write("other", id, "x")).toThrow("closed");
    expect(() => terminals.close("other", id)).toThrow("closed");
    await expect(terminals.read("other", id, 0, 0)).rejects.toThrow("closed");
    await expect(terminals.resize("other", id, 80, 24)).rejects.toThrow("closed");
    expect(terminals.list("phone").map((one) => one.id)).toEqual([id]);
  });

  it("ends what runs in it when it is closed", async () => {
    const { id } = terminals.open("phone", place, 52, 30);
    terminals.write("phone", id, "echo pid=$$=\r");
    const pid = Number((await until(id, /pid=\d+=/)).all.match(/pid=(\d+)=/)![1]);
    const waiting = terminals.read("phone", id, 1_000_000, 20_000);
    terminals.closeAll("phone");
    expect((await waiting).ended).toBe(true);
    await expect.poll(() => {
      try {
        process.kill(pid, 0);
        return "runs";
      } catch {
        return "gone";
      }
    }, { timeout: 5_000 }).toBe("gone");
  });

  it("keeps the engine's own variables out of the shell", async () => {
    process.env.MONOCODE_CONTROL_TOKEN = "engine-secret";
    process.env.SOME_API_KEY = "engine-secret";
    try {
      const { id } = terminals.open("phone", place, 52, 30);
      terminals.write("phone", id, "env | grep -c engine-secret; echo seen$((1+1))\r");
      const { all } = await until(id, "seen2");
      expect(all).toMatch(/\n0\r?\n/);
    } finally {
      delete process.env.MONOCODE_CONTROL_TOKEN;
      delete process.env.SOME_API_KEY;
    }
  });

  it("keeps the newest output of a flood, and says that some is gone", async () => {
    const { id } = terminals.open("phone", place, 80, 30);
    terminals.write("phone", id, "i=0; while [ $i -lt 9000 ]; do echo line-$i-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; i=$((i+1)); done; echo end$((1+1))\r");
    await until(id, "end2", 0);
    const first = await terminals.read("phone", id, 0, 0);
    expect(first.skipped).toBe(true);
    expect(first.data.length).toBeLessThanOrEqual(64 * 1024);
    expect(first.data).toMatch(/^line-\d+-a+\r?\n/);
  }, 20_000);

  it("takes a large paste but refuses a full input queue, including during startup", async () => {
    const part = "x".repeat(32 * 1024);
    const paste = (id: string, count: number) => {
      for (let i = 0; i < count; i++) terminals.write("phone", id, part);
    };
    const early = terminals.open("phone", place, 80, 24);
    paste(early.id, 8);
    expect(() => paste(early.id, 64)).toThrow(/input.*full/i);
    const retry = () => terminals.write("phone", early.id, part, "writer", 1);
    expect(retry).toThrow(/input.*full/i);
    expect(retry).toThrow(/input.*full/i);
    terminals.close("phone", early.id);

    const { id } = terminals.open("phone", place, 80, 24);
    terminals.write("phone", id, "stty -echo; echo rea''dy; sleep 30\r");
    await until(id, /ready\r?\n/);
    paste(id, 8);
    expect(() => paste(id, 64)).toThrow(/input.*full/i);
  });

  it("refuses sizes and input that make no sense", () => {
    expect(() => terminals.open("phone", place, 0, 30)).toThrow("size");
    expect(() => terminals.open("phone", place, "80; reboot", 30)).toThrow("size");
    const { id } = terminals.open("phone", place, 80, 30);
    expect(() => terminals.write("phone", id, "")).toThrow("input");
    expect(() => terminals.write("phone", id, ["x"])).toThrow("input");
  });
});
