import { isRecord } from "./storage";
import {
  CARD_KIND_LABELS, type CardKind, type Pack, type PackCard, type PackExercise, type PackLink, type PackStep, type PackUnit,
} from "./types";

function record(value: unknown, name: string)
{
  if (!isRecord(value)) {
    throw new Error(`Expected a ${name} object.`);
  }
  return value;
}

function list(value: unknown, name: string): unknown[]
{
  if (!Array.isArray(value)) {
    throw new Error(`Expected a list of ${name}.`);
  }
  return value;
}

function text(value: unknown, name: string): string
{
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing or invalid ${name}.`);
  }
  return value;
}

function uniqueId(value: unknown, ids: Set<string>, name: string): string
{
  const id = text(value, `${name} id`);
  if (ids.has(id)) {
    throw new Error(`Duplicate ${name} id "${id}".`);
  }
  ids.add(id);
  return id;
}

function webUrl(value: unknown, name: string): string
{
  const url = text(value, name);
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    throw new Error(`Invalid ${name}. Use an HTTP or HTTPS link.`);
  }
  return url;
}

function readLinks(value: unknown): PackLink[]
{
  const links = list(value, "links");
  if (links.length > 12) {
    throw new Error("Use at most 12 links per pack or step.");
  }
  return links.map(raw => {
    const item = record(raw, "link");
    const url = webUrl(item.url, "link URL");
    if (url.length > 2000) {
      throw new Error("Keep each link URL to 2,000 characters or fewer.");
    }
    if (item.label === undefined) {
      return { url };
    }
    if (typeof item.label !== "string" || item.label.length > 80) {
      throw new Error("Use a link label of at most 80 characters.");
    }
    return { url, label: item.label };
  });
}

export function relativeNote(value: unknown): string
{
  const note = text(value, "note path").replace(/\\/g, "/");
  const parts: string[] = [];
  if (/^[/~]|[:\0]/.test(note)) {
    throw new Error("Use a relative note path.");
  }
  for (const part of note.split("/")) {
    if (part === "..") {
      if (!parts.pop()) {
        throw new Error("The note must stay inside the pack folder.");
      }
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  if (!parts.length) {
    throw new Error("Missing note file name.");
  }
  return parts.join("/");
}

export function exercisePath(value: unknown): string
{
  const path = text(value, "exercise path");
  if (path.length > 200 || /^\/|[\\:\0]/.test(path) ||
      path.split("/").some(part => part === ".." || part.toLowerCase() === ".git")) {
    throw new Error("Use a relative exercise path of at most 200 characters without .., .git or backslashes.");
  }
  return path;
}

// Compare aliases before exercisePath rejects parent segments.
function exercisePathKey(path: string): string
{
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/").toLowerCase().normalize("NFC");
}

function readExercise(raw: unknown): PackExercise
{
  const item = record(raw, "exercise");
  const exercise: PackExercise = { title: text(item.title, "exercise title") };
  if (item.url !== undefined) {
    exercise.url = webUrl(item.url, "exercise URL");
  }
  if (item.dir !== undefined) {
    exercise.dir = exercisePath(item.dir);
  }
  if (item.tests !== undefined) {
    const tests = list(item.tests, "exercise test files");
    if (typeof item.file === "string") {
      const key = exercisePathKey(item.file);
      if (tests.some(test => typeof test === "string" && exercisePathKey(test) === key)) {
        throw new Error("Exercise tests overlap the editable file.");
      }
    }
    exercise.tests = tests.map(exercisePath);
  }
  if (item.file !== undefined) {
    exercise.file = exercisePath(item.file);
  }
  if (item.test !== undefined) {
    exercise.test = text(item.test, "exercise test command");
    if (exercise.test.length > 500 || exercise.test.includes("\0")) {
      throw new Error("Use a valid test command of at most 500 characters.");
    }
  }
  if (item.xp !== undefined) {
    if (typeof item.xp !== "number" || !Number.isSafeInteger(item.xp) || item.xp < 0) {
      throw new Error("Use a whole number of 0 or more for exercise XP.");
    }
    exercise.xp = item.xp;
  }
  return exercise;
}

const runnerId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const packSlug = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function checkedPack(raw: unknown): Pack
{
  const value = record(raw, "pack");
  if (value.schema !== 1) {
    throw new Error("Expected pack schema 1.");
  }
  const slug = text(value.slug, "pack slug");
  // Stricter than the runner's id rule, so every slug is also a valid runner id.
  if (!packSlug.test(slug)) {
    throw new Error("Invalid pack slug.");
  }
  const unitIds = new Set<string>();
  const stepIds = new Set<string>();
  const cardIds = new Set<string>();

  function readCard(raw: unknown, kinds: Set<CardKind>, step: string): PackCard
  {
    const item = record(raw, "card");
    const id = uniqueId(item.id, cardIds, "card");
    const kind = text(item.kind, "card kind") as CardKind;
    if (!Object.prototype.hasOwnProperty.call(CARD_KIND_LABELS, kind)) {
      throw new Error(`Unknown card kind "${kind}".`);
    }
    if (kinds.has(kind)) {
      throw new Error(`Duplicate ${kind} card in step "${step}".`);
    }
    kinds.add(kind);
    const card: PackCard = {
      id, kind, prompt: text(item.prompt, "card prompt"), answer: text(item.answer, "card answer"),
    };
    if (item.example !== undefined) {
      card.example = text(item.example, "card example");
    }
    if (item.why !== undefined) {
      card.why = text(item.why, "card explanation");
    }
    return card;
  }

  function readStep(raw: unknown): PackStep
  {
    const item = record(raw, "step");
    const id = uniqueId(item.id, stepIds, "step");
    const { xp, minutes } = item;
    if (typeof xp !== "number" || !Number.isSafeInteger(xp) || xp < 0) {
      throw new Error(`Invalid XP for step "${id}". Use a whole number of 0 or more.`);
    }
    const kinds = new Set<CardKind>();
    const step: PackStep = {
      id, title: text(item.title, "step title"), xp,
      cards: list(item.cards, "cards").map(card => readCard(card, kinds, id)),
    };
    if (minutes !== undefined) {
      if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) {
        throw new Error(`Invalid minutes for step "${id}".`);
      }
      step.minutes = minutes;
    }
    if (item.note !== undefined) {
      step.note = relativeNote(item.note);
    }
    if (item.links !== undefined) {
      step.links = readLinks(item.links);
    }
    if (item.video !== undefined) {
      const video = record(item.video, "video");
      step.video = { url: webUrl(video.url, "video URL") };
      if (video.label !== undefined) {
        step.video.label = text(video.label, "video label");
      }
    }
    if (item.exercise !== undefined) {
      step.exercise = readExercise(item.exercise);
      if (step.exercise.dir && step.exercise.test) {
        if (!runnerId.test(id)) {
          throw new Error(`Invalid exercise step id "${id}".`);
        }
      }
    }
    return step;
  }

  function readUnit(raw: unknown): PackUnit
  {
    const item = record(raw, "unit");
    return {
      id: uniqueId(item.id, unitIds, "unit"),
      title: text(item.title, "unit title"),
      steps: list(item.steps, "steps").map(readStep),
    };
  }

  const pack: Pack = {
    schema: 1, slug, title: text(value.title, "pack title"),
    units: list(value.units, "units").map(readUnit),
  };
  if (value.tutor !== undefined) {
    pack.tutor = text(value.tutor, "tutor prompt");
  }
  if (value.links !== undefined) {
    pack.links = readLinks(value.links);
  }
  return pack;
}
