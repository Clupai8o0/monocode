import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { HostChildBackend } from "./child-backend";
import { acquireHarnessBridge, configureChildBackend } from "../src/integrations/harness/core/child";
import { discoverAntigravityModels } from "../src/integrations/harness/providers/antigravity/antigravityCatalog";
import { forgetAntigravitySession, sendAntigravityTurn } from "../src/integrations/harness/providers/antigravity/antigravity";
import type { HarnessEvent } from "../src/integrations/harness/core/types";

it("uses agy acp for both a catalog probe and a session with the fake CLI", async () => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-agy-acp-"));
  const path = resolve("tests/fake-agent/bin/agy");
  const sessionEnv = vi.fn((_id: string) => ({
    FAKE_AGENT_HOME: directory, FAKE_AGENT_SPEED: "0.01",
  }));
  const backend = new HostChildBackend({ antigravity: path }, directory, sessionEnv);
  const invoke = vi.spyOn(backend, "invoke");
  configureChildBackend(backend);
  const release = await acquireHarnessBridge();
  try {
    const models = await discoverAntigravityModels(directory);
    expect(models.map((model) => model.nativeId)).toContain("gemini-4-neon-high");
    const events: HarnessEvent[] = [];
    await sendAntigravityTurn({
      sessionId: "fake-agy-session", cwd: directory,
      model: "antigravity:gemini-4-neon-high", text: "hello",
      runtimeMode: "supervised", onEvent: (event) => events.push(event),
    });
    expect(events).toContainEqual({ type: "message.completed" });
    const spawns = invoke.mock.calls.filter(([command]) => command === "harness_spawn");
    expect(spawns).toHaveLength(2);
    expect(spawns[1][1]?.sessionId).toMatch(/^fake-agy-session#\d+$/);
    expect(sessionEnv).toHaveBeenLastCalledWith("fake-agy-session");
    expect(sessionEnv).toHaveBeenNthCalledWith(1, spawns[0][1]?.sessionId);
    for (const [, args] of spawns) {
      expect(args).toMatchObject({ command: path, args: ["acp"], binaryProvider: "antigravity" });
    }
  } finally {
    await forgetAntigravitySession("fake-agy-session");
    await backend.close();
    release();
    rmSync(directory, { recursive: true, force: true });
  }
});
