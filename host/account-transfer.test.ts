import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostChildBackend } from "./child-backend";
import { addAccount } from "./accounts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-account-transfer-"));
  const homes = ["from", "to"].map((id) => {
    const home = join(directory, id);
    mkdirSync(home);
    addAccount(directory, { id, provider: "claude", home });
    return home;
  });
  const backend = new HostChildBackend({}, directory);
  const transfer = (fromAccountId: string | undefined = "from", toAccountId = "to", providerSessionId = "native-thread") =>
    backend.invoke("provider_session_transfer", { provider: "claude", fromAccountId, toAccountId, providerSessionId });
  cleanups.push(async () => {
    await backend.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, homes, transfer };
}

it("carries Claude transcripts, subagents, tool results and edit checkpoints between homes", async () => {
  const { homes, transfer } = setup();
  const files = [
    "projects/fixture/native-thread.jsonl",
    "projects/fixture/native-thread/subagents/agent.jsonl",
    "projects/fixture/native-thread/tool-results/output.txt",
    "file-history/native-thread/checkpoint",
  ];
  for (const file of files) {
    const path = join(homes[0], file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, file);
  }
  writeFileSync(join(homes[0], ".credentials.json"), "credentials must stay put");
  await transfer();
  for (const file of files) {
    const path = join(homes[1], file);
    expect(readFileSync(path, "utf8")).toBe(file);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  }
  expect(existsSync(join(homes[1], ".credentials.json"))).toBe(false);
  await transfer();
  expect(readFileSync(join(homes[1], files[0]), "utf8")).toBe(files[0]);
});

it("uses the inherited Claude config for the default account", async () => {
  const { homes, transfer } = setup();
  const project = join(homes[0], "projects", "fixture");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "native-thread.jsonl"), "history");
  vi.stubEnv("CLAUDE_CONFIG_DIR", homes[0]);
  await transfer("default");
  expect(readFileSync(join(homes[1], "projects", "fixture", "native-thread.jsonl"), "utf8")).toBe("history");
});

it("rejects invalid ids, unknown accounts and missing conversations", async () => {
  const { transfer } = setup();
  await expect(transfer("from", "to", "../escape")).rejects.toThrow("Invalid provider session ID");
  await expect(transfer("missing")).rejects.toThrow('Unknown account "missing" on this host');
  await expect(transfer()).rejects.toThrow("Could not find the Claude conversation to carry over");
  await expect(transfer("from", "from")).resolves.toBeUndefined();
});

it.skipIf(process.platform === "win32").each(["source transcript tree", "source checkpoints", "destination project"])(
  "rejects a symlink at the %s boundary", async (boundary) => {
    const { directory, homes, transfer } = setup();
    const project = join(homes[0], "projects", "fixture");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "native-thread.jsonl"), "history");
    const outside = join(directory, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "private"), "keep this outside");
    const link = boundary === "source transcript tree"
      ? join(project, "native-thread")
      : boundary === "source checkpoints"
        ? join(homes[0], "file-history", "native-thread")
        : join(homes[1], "projects", "fixture");
    mkdirSync(join(link, ".."), { recursive: true });
    symlinkSync(outside, link, "dir");
    await expect(transfer()).rejects.toThrow(/symlink/);
    expect(readFileSync(join(outside, "private"), "utf8")).toBe("keep this outside");
    expect(existsSync(join(outside, "native-thread.jsonl"))).toBe(false);
  },
);

it.skipIf(process.platform === "win32")("accepts a symlink for the registered home itself", async () => {
  const { directory, homes, transfer } = setup();
  const alias = join(directory, "alias");
  symlinkSync(homes[0], alias, "dir");
  addAccount(directory, { id: "alias", provider: "claude", home: alias });
  await expect(transfer("alias", "from")).resolves.toBeUndefined();
});
