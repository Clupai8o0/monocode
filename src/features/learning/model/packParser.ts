import { isRecord } from "./storage";
import {
  CARD_KIND_LABELS, type CardKind, type Pack, type PackCard, type PackStep, type PackUnit,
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

export function checkedPack(raw: unknown): Pack
{
  const value = record(raw, "pack");
  if (value.schema !== 1) {
    throw new Error("Expected pack schema 1.");
  }
  const slug = text(value.slug, "pack slug");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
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
    if (item.video !== undefined) {
      const video = record(item.video, "video");
      step.video = { url: webUrl(video.url, "video URL") };
      if (video.label !== undefined) {
        step.video.label = text(video.label, "video label");
      }
    }
    if (item.exercise !== undefined) {
      const exercise = record(item.exercise, "exercise");
      step.exercise = { title: text(exercise.title, "exercise title") };
      if (exercise.url !== undefined) {
        step.exercise.url = webUrl(exercise.url, "exercise URL");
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
  return pack;
}
