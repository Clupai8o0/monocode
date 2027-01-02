import { expect, it } from "vitest";
import {
  PR_BOOT_MS,
  PR_POLL_MS,
  SMOKE_PR_POLL_KEY,
  beginTick,
  pollIntervalMs,
  smokePollSeconds,
} from "./prWatchRun";

it("polls once a minute, and sooner only for a positive smoke interval", () => {
  expect(PR_POLL_MS).toBe(60_000);
  expect(PR_BOOT_MS).toBe(2_000);
  expect(SMOKE_PR_POLL_KEY).toBe("monocode.smoke.prPollSeconds");
  expect(pollIntervalMs(null)).toBe(60_000);
  expect(pollIntervalMs(1)).toBe(1_000);
  expect(smokePollSeconds(null)).toBeNull();
  expect(smokePollSeconds("")).toBeNull();
  expect(smokePollSeconds("0")).toBeNull();
  expect(smokePollSeconds("-3")).toBeNull();
  expect(smokePollSeconds("nope")).toBeNull();
  expect(smokePollSeconds("1")).toBe(1);
  expect(smokePollSeconds("2.5")).toBe(2.5);
});

it("skips a tick that is still running", () => {
  expect(beginTick(false)).toBe(true);
  expect(beginTick(true)).toBe(false);
});
