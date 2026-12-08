import { afterEach, describe, expect, it } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import {
  applySessionSync,
  type HostDescriptor,
  type HostSession,
  type SessionSync,
  type SessionWatchResult,
} from "../src/features/connections/model/protocol";
import { TwoProcessHarness } from "./two-process-harness";

// The Mac's lid closes while a turn runs on the host: the app sends nothing
// until it wakes. The turn must carry on, and one round trip on wake must bring
// the tab up to date. MONOCODE_LID_SECONDS=120 runs the full two-minute case.
const LID_SECONDS = Number(process.env.MONOCODE_LID_SECONDS ?? 3);
// The fake agent runs at speed 0.2: `secs` is five times real time. The turn
// ends a little before the lid opens.
const TURN_SECS = Math.max(1, Math.floor(LID_SECONDS * 0.8 * 5));
const WAKE_BUDGET_MS = 3_000;

const fixtures: TwoProcessHarness[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
});

describe.each(["codex", "claude"] as const)("lid close (%s)", (provider) => {
  it(
    `a turn carries on through ${LID_SECONDS}s of silence and the tab catches up on wake`,
    async () => {
      const host = new TwoProcessHarness();
      fixtures.push(host);
      await host.prepare();
      await host.start();
      const sessionId = await host.createSession(provider);
      const sync = async (known?: HostSession) =>
        applySessionSync(
          known,
          await host.rpc<SessionSync>("sessions.sync", {
            sessionId,
            revision: known?.revision,
          }),
        );

      await host.send(sessionId, `[[fake:long secs=${TURN_SECS}]]`);
      let seen = await sync();
      const deadline = performance.now() + 5_000;
      while (seen.status !== "running" && performance.now() < deadline) {
        await delay(50);
        seen = await sync(seen);
      }
      expect(seen.status).toBe("running");
      const before = await host.rpc<HostDescriptor>("environment.describe", {});

      // Lid closed: no requests at all.
      await delay(LID_SECONDS * 1_000);

      // Wake: what the app's link does, timed against the speed budget.
      const woke = performance.now();
      const described = await host.rpc<HostDescriptor>("environment.describe", {});
      const watched = await host.rpc<SessionWatchResult>("sessions.watch", {
        known: { [sessionId]: seen.revision },
        bootId: described.boot?.bootId,
        timeoutMs: 1_000,
      });
      expect(watched.timedOut).toBe(false);
      expect(watched.changed).toEqual([
        { id: sessionId, revision: expect.any(Number) },
      ]);
      const now = await sync(seen);
      const caughtUp = performance.now() - woke;

      expect(described.boot?.bootId).toBe(before.boot?.bootId);
      expect(now.revision).toBe(watched.changed[0].revision);
      expect(now.status).toBe("idle");
      expect(now.session.busy).toBe(false);
      expect(
        now.session.blocks.some((block) => block.role === "assistant" && block.text.length > 0),
      ).toBe(true);
      expect(
        now.session.blocks.filter((block) => block.role === "system" && /interrupted/i.test(block.text)),
      ).toHaveLength(0);
      expect(caughtUp).toBeLessThan(WAKE_BUDGET_MS);
    },
    LID_SECONDS * 1_000 + 30_000,
  );
});
