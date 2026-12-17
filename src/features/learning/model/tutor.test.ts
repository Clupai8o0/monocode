// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import demo from "./__fixtures__/demo-pack.json";
import {
  chatProjectFor,
  LEARN_CHAT_EVENT,
  requestLearnChat,
  teachPrompt,
} from "./tutor";
import type { LoadedPack } from "./types";

const loaded: LoadedPack = { pack: demo as LoadedPack["pack"], dir: "/packs/demo" };
const unit = loaded.pack.units[0];
const [step, plain] = unit.steps;

it("fills every placeholder, including repeats and absent fields", () => {
  const tutor = "{pack}|{unit}|{step}|{note}|{exercise}|{step}|{other}";
  const custom = { ...loaded, pack: { ...loaded.pack, tutor } };
  expect(teachPrompt(custom, unit, step)).toBe("Demo|Tiles|Pairs|/packs/demo/notes/pairs.md|Match two|Pairs|{other}");
  expect(teachPrompt(custom, unit, plain)).toBe("Demo|Tiles|Rows|||Rows|{other}");
});

it("asks for recall and hints using only names and paths", () => {
  const prompt = teachPrompt(loaded, unit, step);
  for (const part of ["Demo", "Tiles", "Pairs", "/packs/demo/notes/pairs.md", "Match two"]) {
    expect(prompt).toContain(part);
  }
  expect(prompt).toMatch(/ask.*before/i);
  expect(prompt).toMatch(/hint.*before/i);
  expect(prompt).toMatch(/one step at a time/i);
  expect(prompt).not.toContain(step.cards[0].prompt);
  expect(prompt).not.toContain(step.cards[0].answer);
  expect(teachPrompt(loaded, unit, plain)).not.toMatch(/undefined|note/i);
});

it("delivers the request to the chat listener", () => {
  const listener = vi.fn();
  window.addEventListener(LEARN_CHAT_EVENT, listener, { once: true });
  const request = { cwd: loaded.dir, title: step.title, prompt: "Try it" };
  requestLearnChat(request);
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({ detail: request }));
});

it("runs the chat in the deepest open project that holds the course", () => {
  const projects = ["/vault", "/vault/sources", "/code/app", "/vault-old"];
  expect(chatProjectFor("/vault/sources/courses/js", projects)).toBe("/vault/sources");
  expect(chatProjectFor("/vault/sources", projects)).toBe("/vault/sources");
  expect(chatProjectFor("/vault-old/x", ["/vault"])).toBe("/vault-old/x");
  expect(chatProjectFor("/elsewhere/js", projects)).toBe("/elsewhere/js");
});
