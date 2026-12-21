import { joinPath, pathKey } from "../../../shared/lib/paths";
import { cachedMachineName } from "../../connections/model/connections";
import { notionCache, thisWeekSteps } from "../notion/sync";
import { matchesDatabase } from "../ui/syncStatus";
import { exerciseRunnable } from "./exercise";
import { loadLearnSettings } from "./learnSettings";
import { checkedPack, packSlug } from "./packParser";
import { PACK_FILE, packsSnapshot, readPackText, refreshPacks, writePack } from "./packs";
import { packPercent, todayPlan } from "./plan";
import { deriveProgress, loadEvents } from "./progress";
import { isRecord } from "./storage";
import type { LearnEvent, LearnSettings, NotionCache, Pack, PacksSnapshot } from "./types";

export type LearnAgentDeps = {
  settings(): LearnSettings;
  snapshot(): PacksSnapshot;
  refresh(afterWrite?: boolean): Promise<void>;
  events(): readonly LearnEvent[];
  notion(): NotionCache;
  hubName(id: string): string | undefined;
  now(): number;
  readText(file: string): Promise<string | null>;
  write: typeof writePack;
};

export const appLearnDeps: LearnAgentDeps = {
  settings: loadLearnSettings, snapshot: packsSnapshot, refresh: afterWrite => refreshPacks(undefined, afterWrite),
  events: loadEvents, notion: notionCache, hubName: cachedMachineName, now: () => Date.now(),
  readText: readPackText, write: writePack,
};

type Fields = Record<string, unknown>;

function fields(raw: unknown, name: string, allowed: string[]): Fields
{
  if (!isRecord(raw)) {
    throw new Error(`Use an object for ${name}.`);
  }
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      throw new Error(`Remove ${name}.${key}. Agents cannot set this field.`);
    }
  }
  for (const [key, limit] of Object.entries({ title: 120, prompt: 400, answer: 600, why: 300, example: 600 })) {
    const value = raw[key];
    if (value !== undefined && (typeof value !== "string" || !value.trim() || value.length > limit)) {
      throw new Error(`Use text of 1 to ${limit} characters for ${name}.${key}.`);
    }
  }
  return raw;
}

function list(value: unknown, name: string): unknown[]
{
  if (!Array.isArray(value)) {
    throw new Error(`Use a list for ${name}.`);
  }
  return value;
}

function slugOf(value: unknown): string
{
  if (typeof value !== "string" || !packSlug.test(value)) {
    throw new Error("Use a pack slug of 1 to 64 lowercase letters, digits and dashes, starting with a letter or digit.");
  }
  return value;
}

function setLinks(target: Fields, input: Fields)
{
  if (input.links === undefined) {
    return;
  }
  const existing: Fields[] = Array.isArray(target.links) ? [...target.links] : [];
  target.links = list(input.links, "links").map(item => {
    const link = fields(item, "link", ["url", "label"]);
    const index = existing.findIndex(entry => entry.url === link.url);
    const old = index < 0 ? {} : existing.splice(index, 1)[0];
    // Keep hand-written metadata on retained references, but replace the label.
    const next = { ...old, ...link };
    if (link.label === undefined) {
      delete next.label;
    }
    return next;
  });
}

const cardFields = ["id", "kind", "prompt", "answer", "example", "why"];
const stepFields = ["id", "title", "minutes", "xp", "video", "exercise", "cards", "links"];
const packFields = ["slug", "title", "links", "units"];

function counts()
{
  return { units: 0, steps: 0, cards: 0 };
}

/** Validate with checkedPack, but never serialize its projection: it drops hand-written fields. */
export function mergeRoadmap(raw: unknown, input: unknown, stepsDone?: ReadonlySet<string>)
{
  const change = fields(input, "pack", packFields);
  const slug = slugOf(change.slug);
  if (raw !== null && checkedPack(raw).slug !== slug) {
    throw new Error("The slug in pack.json must match the pack folder.");
  }
  const pack: Fields = raw === null ? { schema: 1, slug, units: [] } : structuredClone(raw as Fields);
  const added = counts();
  const updated = counts();
  let steps = 0;

  // Child edits count separately. Adding a card alone doesn't update its step or unit.
  function mergeList(
    parent: Fields, kind: keyof typeof added, items: unknown, allowed: string[],
    apply: (target: Fields, patch: Fields) => void,
  )
  {
    const incoming = list(items, kind);
    if (kind === "units" && incoming.length > 60) {
      throw new Error("Send at most 60 units at a time.");
    }
    if (kind === "steps") {
      steps += incoming.length;
      if (steps > 400) {
        throw new Error("Send at most 400 steps at a time.");
      }
    }
    const rows = parent[kind] as Fields[];
    const byId = new Map(rows.map(row => [row.id, row]));
    const seen = new Set<string>();
    for (const item of incoming) {
      const patch = fields(item, kind, allowed);
      const { id } = patch;
      if (typeof id !== "string" || !id.trim()) {
        throw new Error(`Give each item in ${kind} a text id.`);
      }
      if (seen.has(id)) {
        throw new Error(`Duplicate id "${id}" in ${kind}. Send each id once.`);
      }
      seen.add(id);
      const old = byId.get(id);
      const row = old ?? { id };
      const before = JSON.stringify(row);
      apply(row, patch);
      if (!old) {
        rows.push(row);
        added[kind]++;
      } else if (before !== JSON.stringify(row)) {
        updated[kind]++;
      }
      if (kind === "units" && patch.steps !== undefined) {
        mergeList(row, "steps", patch.steps, stepFields, applyStep);
      } else if (kind === "steps" && patch.cards !== undefined) {
        mergeList(row, "cards", patch.cards, cardFields, applyCard);
      }
    }
  }

  function applyCard(row: Fields, patch: Fields)
  {
    // Replace the card, retaining only additional local metadata.
    for (const key of cardFields) {
      if (key in patch) {
        row[key] = patch[key];
      } else {
        delete row[key];
      }
    }
  }

  function applyStep(row: Fields, patch: Fields)
  {
    // A step added back under an id that was already completed counts as completed too.
    if (patch.xp !== undefined && patch.xp !== (row.xp ?? 10) && stepsDone?.has(`${slug}/${row.id}`)) {
      throw new Error(`Leave out xp for completed step "${row.id}" to keep its earned XP.`);
    }
    row.cards ??= [];
    row.xp ??= 10;
    for (const key of ["title", "minutes", "xp"]) {
      if (key in patch) {
        row[key] = patch[key];
      }
    }
    if (patch.video !== undefined) {
      const video = fields(patch.video, "video", ["url", "label"]);
      const old = isRecord(row.video) ? row.video : {};
      // Like a link: the label sent is the label, so an old one never sits on a new video.
      row.video = { ...old, url: video.url, label: video.label };
    }
    if (patch.exercise !== undefined) {
      const exercise = fields(patch.exercise, "exercise", ["title", "url"]);
      const old = isRecord(row.exercise) ? row.exercise : {};
      row.exercise = { ...old, ...exercise };
    }
    setLinks(row, patch);
  }

  if (change.title !== undefined) {
    pack.title = change.title;
  }
  setLinks(pack, change);
  if (change.units !== undefined) {
    mergeList(pack, "units", change.units, ["id", "title", "steps"], (row, patch) => {
      row.steps ??= [];
      if (patch.title !== undefined) {
        row.title = patch.title;
      }
    });
  }
  checkedPack(pack);
  return { pack: pack as Pack, added, updated, changed: JSON.stringify(raw) !== JSON.stringify(pack) };
}

function readRaw(text: string | null)
{
  if (text === null) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(text);
    if (isRecord(raw)) {
      return raw;
    }
  } catch {
    // Avoid returning fragments of private pack text in a JSON syntax error.
  }
  throw new Error("Fix the JSON in pack.json before saving changes.");
}

async function save(input: Fields, folder: string, deps: LearnAgentDeps)
{
  fields(input, "request", ["pack", "mode"]);
  if (!folder) {
    throw new Error("Pick a Courses folder in Settings > Learn first.");
  }
  if (new TextEncoder().encode(JSON.stringify(input)).length > 256 * 1024) {
    throw new Error("Send at most 256 KB of roadmap changes at a time.");
  }
  if (input.mode !== undefined && input.mode !== "merge" && input.mode !== "create") {
    throw new Error("Use merge or create for mode.");
  }
  const slug = slugOf(fields(input.pack, "pack", packFields).slug);
  const dir = joinPath(folder, slug);
  const file = joinPath(dir, PACK_FILE);
  if (deps.snapshot().status === "loading") {
    await deps.refresh();
  }
  const loaded = deps.snapshot().packs.find(item => item.pack.slug === slug);
  if (loaded && pathKey(loaded.dir) !== pathKey(dir)) {
    throw new Error("This slug already belongs to a different folder. Match its folder name to the slug first.");
  }
  for (let attempt = 1; ; attempt++) {
    const expected = await deps.readText(file);
    if (input.mode === "create" && expected !== null) {
      throw new Error("This pack slug already exists. Choose another slug or use merge.");
    }
    const { stepsDone } = deriveProgress(deps.events(), [], deps.now());
    const { pack, added, updated, changed } = mergeRoadmap(readRaw(expected), input.pack, stepsDone);
    const result = { slug, created: expected === null, added, updated, file };
    if (!changed) {
      return { ...result, backup: null };
    }
    let written;
    try {
      written = await deps.write({ folder, slug, expected, text: JSON.stringify(pack, null, 2) + "\n" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "Pack changed on disk. Try again." && attempt < 3) {
        continue;
      }
      throw error;
    }
    await deps.refresh(true);
    return { ...result, backup: written.backup };
  }
}

export async function handleLearnAction(action: string, input: Fields, deps: LearnAgentDeps)
{
  const { folder, notionDatabase, hub, currentPack, newPerDay } = deps.settings();
  if (action === "learn.roadmap.save") {
    return save(input, folder, deps);
  }
  if (action !== "learn.status" && action !== "learn.pack.read") {
    throw new Error("Unknown Learn action.");
  }
  fields(input, "request", action === "learn.status" ? [] : ["pack", "cards"]);
  if (folder && deps.snapshot().status === "loading") {
    await deps.refresh();
  }
  const { packs, problems } = folder ? deps.snapshot() : { packs: [], problems: [] };
  const now = deps.now();
  const events = deps.events();
  const progress = deriveProgress(events, packs, now);
  const done = (slug: string, id: string) => progress.stepsDone.has(`${slug}/${id}`);
  if (action === "learn.status") {
    const { review, next } = todayPlan(packs, progress, now, newPerDay, currentPack);
    const due = new Map<string, number>();
    for (const item of review) {
      due.set(item.pack, (due.get(item.pack) ?? 0) + 1);
    }
    const cache = deps.notion();
    const week = matchesDatabase(cache, notionDatabase) ? thisWeekSteps(cache.rows, packs, now) : [];
    const planned = week.length ? week : next ? [next] : [];
    return {
      folder: folder || null, notion: !!notionDatabase, hub: hub ? deps.hubName(hub) ?? hub : null,
      xp: progress.xp, streak: progress.streak, problems,
      packs: packs.map(loaded => {
        const { slug, title, units } = loaded.pack;
        const steps = units.flatMap(unit => unit.steps);
        return {
          slug, title, units: units.length, steps: steps.length,
          stepsDone: steps.filter(step => done(slug, step.id)).length,
          percent: packPercent(loaded, progress), cardsDue: due.get(slug) ?? 0,
        };
      }),
      thisWeek: planned.map(({ pack: { pack }, step }) => ({
        pack: pack.slug, step: step.id, title: step.title, done: done(pack.slug, step.id),
      })),
    };
  }

  const slug = slugOf(input.pack);
  if (input.cards !== undefined && typeof input.cards !== "boolean") {
    throw new Error("Use true or false for cards.");
  }
  const pack = packs.find(item => item.pack.slug === slug)?.pack;
  if (!pack) {
    throw new Error("Pack not found. Use learn.status to check the slug.");
  }
  const misses = new Map<string, number>();
  for (const event of events) {
    if (event.type === "card" && event.pack === slug && event.result === "missed") {
      misses.set(event.card, (misses.get(event.card) ?? 0) + 1);
    }
  }
  return {
    slug, title: pack.title, links: pack.links ?? [],
    units: pack.units.map(unit => ({
      id: unit.id, title: unit.title,
      steps: unit.steps.map(step => {
        const { id, title, minutes, video, note, links, xp, exercise, cards } = step;
        return {
          id, title, minutes, video, note, links: links ?? [], xp, done: done(slug, id),
          misses: cards.reduce((count, card) => count + (misses.get(card.id) ?? 0), 0),
          cards: input.cards ? cards : cards.length,
          exercise: exercise && {
            title: exercise.title, url: exercise.url, runnable: exerciseRunnable(exercise),
            result: progress.exerciseLast?.get(`${slug}/${id}`) ?? null,
          },
        };
      }),
    })),
  };
}
