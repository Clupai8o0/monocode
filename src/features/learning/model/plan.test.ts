import { expect, it } from "vitest";
import demo from "./__fixtures__/demo-pack.json";
import { packPath, packPercent, reviewQueue, todayPlan } from "./plan";
import { deriveProgress } from "./progress";
import { DAY_MS } from "./schedule";
import type { LearnEvent, LoadedPack, Pack } from "./types";

const loaded: LoadedPack = { pack: demo as Pack, dir: "/demo" };
const other = { pack: { ...loaded.pack, slug: "other" }, dir: "/other" };
const packs = [loaded, other];
const now = new Date(2026, 1, 2, 12).getTime();
const empty = deriveProgress([], packs, now);

function done(step: string): LearnEvent
{
  return { type: "step-done", pack: "demo", id: step, step, at: now };
}

it("shows completed, current, next and locked units and rounds the percent", () => {
  const pack = { ...loaded.pack, units: Array.from({ length: 4 }, (_, i) => ({
    id: String(i), title: String(i),
    steps: [{ ...loaded.pack.units[0].steps[0], id: String(i) }],
  })) };
  const progress = deriveProgress([done("0"), done("pairs")], packs, now);
  const path = packPath({ pack, dir: loaded.dir }, progress);
  expect(path.map(row => row.status)).toEqual(["done", "now", "next", "locked"]);
  expect(packPath(loaded, progress)[0]).toMatchObject({ done: 1, total: 2, status: "now" });
  expect(packPercent(loaded, progress)).toBe(33);
  expect(packPercent({ ...loaded, pack: { ...loaded.pack, units: [] } }, empty)).toBe(0);
});

it("puts all due cards first, even for later steps, then caps new cards in path order", () => {
  const progress = deriveProgress([
    { id: "a", at: now - DAY_MS, type: "card", pack: "demo", card: "move", result: "missed" },
    { id: "b", at: now - 5 * DAY_MS, type: "card", pack: "other", card: "line", result: "had" },
    { id: "c", at: now - DAY_MS, type: "card", pack: "demo", card: "count", result: "had" },
  ], packs, now);
  const queue = reviewQueue(packs, progress, now, 2);
  expect(queue.map(i => [i.pack, i.card.id, i.isNew])).toEqual([
    ["other", "line", false], ["demo", "move", false],
    ["demo", "twins", true], ["other", "twins", true],
  ]);
  expect(reviewQueue(packs, progress, now, 0)).toEqual(queue.slice(0, 2));
  expect(queue[1].unit).toBe(loaded.pack.units[1]);
  expect(queue[1].step.id).toBe("turn");
});

it("offers cards from done steps and the first unfinished step only", () => {
  expect(reviewQueue([loaded], empty, now, 10).map(i => i.card.id)).toEqual(["twins", "count"]);
  const progress = deriveProgress([done("pairs")], packs, now);
  expect(reviewQueue([loaded], progress, now, 10).map(i => i.card.id)).toEqual(["twins", "count", "line"]);
});

it("does not refill today's new-card allowance on reopening a review", () => {
  const first: LearnEvent = { id: "1", at: now, type: "card", pack: "demo", card: "twins", result: "had" };
  const events = [first, { ...first, id: "2" }];
  expect(reviewQueue(packs, deriveProgress(events, packs, now), now, 2)).toHaveLength(1);
  const tomorrow = now + DAY_MS;
  expect(reviewQueue(packs, deriveProgress(events, packs, tomorrow), tomorrow, 2)).toHaveLength(2);
});

it("prefers the selected pack for today's step and falls back when finished", () => {
  const plan = todayPlan(packs, empty, now, 1, "other");
  expect(plan.next?.pack).toBe(other);
  expect(plan.review).toHaveLength(1);
  const progress = deriveProgress(["pairs", "rows", "turn"].map(done), packs, now);
  expect(packPercent(loaded, progress)).toBe(100);
  expect(todayPlan(packs, progress, now, 1, "demo").next?.pack).toBe(other);
  expect(todayPlan([loaded], progress, now, 1).next).toBeUndefined();
});
