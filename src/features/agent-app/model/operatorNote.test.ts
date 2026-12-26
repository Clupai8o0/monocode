import { describe, expect, it } from "vitest";
import { operatorNote } from "./operatorNote";

describe("operatorNote", () => {
  const cli = "'/Applications/MonoCode.app/Contents/MacOS/monocode' app";

  it("advertises project Mono setup only in ordinary sessions", () => {
    for (const reason of ["default", "command"] as const) {
      const note = operatorNote({ cli, reason });
      expect(note).toContain("monos.list");
      expect(note).toContain("monos.configure");
    }
    expect(operatorNote({ cli, reason: "mono" })).not.toContain("monos.configure");
  });

  it("tells a default session it needs no command and can reach other projects", () => {
    const note = operatorNote({ cli, reason: "default" });
    expect(note).toMatch(/^<monocode_app>\nApp access is on in this thread\./);
    expect(note).toContain(`Run \`${cli} --help\``);
    expect(note).toContain('pass `"project"`');
    expect(note).toContain("Client projects are walled off");
    expect(note).not.toContain("/operator");
    expect(note.endsWith("</monocode_app>")).toBe(true);
    expect(note).toContain("Project home, shown under every new chat");
    expect(note).toContain("`.claude/handoff.md`");
  });

  it("tells a client session it is walled in", () => {
    const note = operatorNote({ cli, reason: "default", client: true });
    expect(note).toContain("This is a client project");
    expect(note).not.toContain('pass `"project"`');
  });

  it("tells every agent to give each decision its own clickable choices", () => {
    for (const reason of ["default", "command", "mono"] as const) {
      const note = operatorNote({ cli, reason });
      expect(note).toContain("one `- [ ]` sub-item per choice");
      expect(note).toContain("One choice per box");
    }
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
