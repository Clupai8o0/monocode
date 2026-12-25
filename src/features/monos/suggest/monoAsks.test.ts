// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../../sessions/model/session";
import {
  createMono,
  findMono,
  MONO_ASK_LENGTH,
  MONO_ASKS_MAX,
  saveMonoAsks,
  saveMonoJob,
  updateMono,
} from "../model/mono";
import { floatingMonoRoster, withMonoAsks } from "../model/floatingMono";
import { STARTER_MONOS } from "../starters/allStarterMonos";
import { FIXER_MONO } from "../starters/fixerMono";
import { ensureStarterMono } from "../starters/starterMono";
import { monoAsks, monoRestsAt } from "./monoAsks";

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const asksOf = (id: string) => monoAsks(findMono(id)!);
const labels = (id: string) => asksOf(id).map((ask) => ask.label);

it("gives every starter Mono suggestions of its own", () => {
  const seen = new Set<string>();
  for (const spec of STARTER_MONOS) {
    const own = labels(ensureStarterMono(spec)!);
    expect(own.length).toBeGreaterThanOrEqual(3);
    expect(own.length).toBeLessThanOrEqual(MONO_ASKS_MAX);
    for (const label of own) {
      expect(seen.has(label)).toBe(false);
      seen.add(label);
    }
  }
});

it("names Fixer's only project, and leaves the place open otherwise", () => {
  const id = ensureStarterMono(FIXER_MONO)!;
  expect(asksOf(id)[0].prompt).toBe("Fix this bug in ");
  updateMono(id, (mono) => ({ ...mono, projects: ["/code/app"] }));
  expect(asksOf(id)[0].prompt).toBe("Fix this bug in app: ");
  updateMono(id, (mono) => ({ ...mono, projects: ["/code/app", "/code/site"] }));
  expect(asksOf(id)[0].prompt).toBe("Fix this bug in ");
});

it("knows the earlier Monos by name and falls back for the user's own", () => {
  const { id } = createMono();
  expect(labels(id)).toContain("What can you do?");
  updateMono(id, (mono) => ({ ...mono, name: "Logo Maker" }));
  expect(labels(id)).toContain("Design a logo");
  updateMono(id, (mono) => ({ ...mono, name: "constructor", projects: ["/code/app"] }));
  expect(asksOf(id)[0].prompt).toBe("What’s going on in app?");
});

it("offers the user's suggestions instead, cleaned, until they are cleared", () => {
  const id = ensureStarterMono(FIXER_MONO)!;
  saveMonoAsks(id, [" Run  the tests ", "", "Run the tests", "x".repeat(200), "c", "d", "e"]);
  expect(asksOf(id)).toEqual(
    ["Run the tests", "x".repeat(MONO_ASK_LENGTH), "c", "d"].map((text) => ({
      label: text,
      prompt: text,
    })),
  );
  saveMonoAsks(id, []);
  expect(findMono(id)).not.toHaveProperty("asks");
  expect(labels(id)).toContain("Fix a bug");
});

it("hands the floating chat the job and the suggestions", () => {
  ensureStarterMono(FIXER_MONO);
  const [entry] = withMonoAsks(floatingMonoRoster(true));
  expect(entry.job).toBe(FIXER_MONO.job);
  expect(entry.asks?.[0].label).toBe("Fix a bug");
});

it("never keeps half an emoji when it cuts a line", () => {
  const id = ensureStarterMono(FIXER_MONO)!;
  saveMonoAsks(id, ["x".repeat(79) + "😀"]);
  saveMonoJob(id, "y".repeat(59) + "😀");
  expect(findMono(id)!.asks).toEqual(["x".repeat(79)]);
  expect(findMono(id)!.job).toBe("y".repeat(59));
});

it("waits until the user's last turn is half an hour old", () => {
  const rested = (blocks: Block[], at: number) => at >= monoRestsAt(blocks);
  const minute = 60_000;
  const now = 100 * minute;
  const user = (extra: Partial<Block>): Block[] => [
    { id: "u", role: "user", text: "hi", ...extra },
    { id: "a", role: "assistant", text: "hello" },
  ];
  expect(rested([], now)).toBe(true);
  expect(rested([{ id: "a", role: "assistant", text: "habit" }], now)).toBe(true);
  expect(rested(user({ startedAt: now - 5 * minute }), now)).toBe(false);
  expect(rested(user({ startedAt: now - 31 * minute }), now)).toBe(true);
  expect(
    rested(user({ startedAt: now - 60 * minute, durationMs: 40 * minute }), now),
  ).toBe(false);
  // A turn the app started for a finished session is not the user talking.
  expect(
    rested(
      [
        ...user({ startedAt: now - 60 * minute }),
        { id: "i", role: "user", text: "", internal: true, startedAt: now },
      ],
      now,
    ),
  ).toBe(true);
});
