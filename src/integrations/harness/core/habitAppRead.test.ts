import { expect, it } from "vitest";
import { habitAppRead, habitReadOption } from "./habitAppRead";

const cli = "'/Apps/Mono Code' app";
const recent = `${cli} chats.recent --json '{"days":7}'`;

it("accepts a single read from the supplied app executable, including a shell argv", () => {
  expect(habitAppRead(cli, recent)).toBe(true);
  expect(habitAppRead(cli, ["/bin/zsh", "-lc", recent])).toBe(true);
  for (const action of ["--help", "projects.look", "memory.search", "chats.read", "sessions.list", "worktrees.list"]) {
    expect(habitAppRead(cli, `${cli} ${action}`)).toBe(true);
  }
  expect(habitAppRead(undefined, recent)).toBe(false);
});

it("keeps writes, substituted executables and compound commands supervised", () => {
  for (const command of [
    `${cli} sessions.suggest`, `${cli} sessions.start`, `${cli} projects.look.set`,
    `${cli} memory.add`, `${cli} artifacts.write`, `${cli} habits.run`,
    `${cli} chats.read --input file`, `${cli} chats.read --json "$(other)"`,
    `${cli} chats.read --json '{}' 'x'`, `${cli} chats.read --json 'bad'`,
    "/tmp/monocode app chats.read", recent + " >file", recent + " && other",
    recent + "\nother", ["other", "-c", recent], ["/bin/bash", "-c", recent, "extra"],
  ]) expect(habitAppRead(cli, command)).toBe(false);
});

it("uses only a raw command and one-time permission in ACP", () => {
  const toolCall = { kind: "execute", title: recent, rawInput: { command: recent } };
  const permanent = { kind: "allow_always", optionId: "permanent" };
  const options = [permanent, { kind: "allow_once", optionId: "once" }];
  expect(habitReadOption(cli, { toolCall, options })).toBe("once");
  expect(habitReadOption(cli, { toolCall, options: [permanent] })).toBeNull();
  expect(habitReadOption(cli, { toolCall: { ...toolCall, rawInput: {} }, options })).toBeNull();
  for (const extra of [{ env: {} }, { args: ["other"] }, { dangerouslyDisableSandbox: true }]) {
    const rawInput = { command: recent, ...extra };
    expect(habitReadOption(cli, { toolCall: { ...toolCall, rawInput }, options })).toBeNull();
  }
  expect(habitReadOption(cli, { toolCall: { ...toolCall, kind: "edit" }, options })).toBeNull();
});
