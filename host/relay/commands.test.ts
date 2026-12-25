import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { askHost } from "../lifecycle";
import { answerRelayCommand, runConnect } from "./commands";

vi.mock("../lifecycle", () => ({ askHost: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

it("stops waiting for a code that a newer one replaced", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-connect-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.mocked(askHost).mockImplementation(async (_state, body) => {
    const command = body as Record<string, unknown>;
    const result = command.action === "relay.code"
      ? { link: "https://phones.example/1", secret: "old", expiresAt: Date.now() + 60_000 }
      : answerRelayCommand(undefined as never, () => undefined, command);
    return JSON.stringify({ result });
  });
  try {
    await expect(runConnect({} as never, directory, { relay: "https://phones.example", allow: "chat", json: false }))
      .rejects.toThrow("replaced by a newer one");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("finds a phone that joined in the code's last second", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-connect-"));
  const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const expiresAt = Date.now() + 400;
  vi.mocked(askHost).mockImplementation(async (_state, body) => {
    const { action } = body as Record<string, unknown>;
    const result = action === "relay.code" ? { link: "https://phones.example/1", secret: "one", expiresAt }
      : action === "relay.used" ? (Date.now() < expiresAt ? null : { id: "phone-1", name: "Pixel", rights: [] })
        : { state: "connected", phones: [] };
    return JSON.stringify({ result });
  });
  try {
    await runConnect({} as never, directory, { relay: "https://phones.example", allow: "chat", json: false });
    expect(said.mock.calls.flat().join("\n")).toContain("Connected: Pixel");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
