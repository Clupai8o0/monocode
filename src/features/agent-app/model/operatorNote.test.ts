import { describe, expect, it } from "vitest";
import { operatorNote } from "./operatorNote";

describe("operatorNote", () => {
  const cli = "'/Applications/MonoCode.app/Contents/MacOS/monocode' app";

  it("tells a default session it needs no command and can reach other projects", () => {
    const note = operatorNote({ cli, reason: "default" });
    expect(note).toMatch(/^<monocode_app>\nApp access is on in this thread\./);
    expect(note).toContain(`Run \`${cli} --help\``);
    expect(note).toContain('pass `"project"`');
    expect(note).toContain("Client projects are walled off");
    expect(note).not.toContain("/operator");
    expect(note.endsWith("</monocode_app>")).toBe(true);
  });

  it("tells a client session it is walled in", () => {
    const note = operatorNote({ cli, reason: "default", client: true });
    expect(note).toContain("This is a client project");
    expect(note).not.toContain('pass `"project"`');
  });

  it("keeps the Mono and command openings", () => {
    expect(operatorNote({ cli, reason: "mono" })).toContain(
      "App access is always enabled in this thread.",
    );
    expect(operatorNote({ cli, reason: "mono" })).not.toContain("Client projects");
    expect(operatorNote({ cli, reason: "command" })).toContain(
      "The user's Operator command enables app access",
    );
  });
});
