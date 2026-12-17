import { describe, expect, it } from "vitest";
import { parsePlan } from "./planModel";

const YAP = `# Yap: plan

**See the feel first.**

| Phase | What | Done when |
|---|---|---|
| 0.0 Mockups | Clickable looks (Kickoff, in chat) | Sam picks a look |
| 0.2 Feel test | Measure opening | Open to typing under 1 s, no typing lag at 10,000 words, Sam likes the feel |
| 1 Daily writer | New note on every open | Sam can journal offline, reopen attached screenshots/files, and nothing is lost after killing the app |
| 4 Rewards | Closing moment | Each note grows a plant; everything can be turned off |

## Open questions

| Question | Who |
|---|---|
| Final name | Sam |
`;

const GLOW = `# Glow up

| Step | Done when |
|---|---|
| 0.1 Monorepo scaffold: pnpm + Turborepo, \`apps/web\` | \`pnpm test\` and \`pnpm lint\` pass |
| 0.2 Vercel + Neon: project in \`syd1\` | \`/api/health\` returns 200 |
`;

const JOBBIRD = `| Step | What | Done when | Status |
| --- | --- | --- | --- |
| M1 Taste loop | review | ✓ your answers change the ranking | Done (Sam, 2 Nov) |
| M2 Spend cap | cap \\| warn | a run that could pass the cap is refused | In progress |
`;

const CSTACK = `# Roadmap

| # | Change | Why | Size |
|---|---|---|---|
| 1 | Interfaces doc | MonoCode parses these | M |
| 2 | Find claims.py | Fixed path today | S |
`;

describe("parsePlan", () => {
  it("reads Kickoff's Phase | What | Done when table and skips later tables", () => {
    const plan = parsePlan(YAP);
    expect(plan?.title).toBe("Yap: plan");
    expect(plan?.hasStatusColumn).toBe(false);
    expect(plan?.phases.map((phase) => phase.id)).toEqual(["0.0", "0.2", "1", "4"]);
    expect(plan?.phases[0]).toMatchObject({
      name: "Mockups",
      what: "Clickable looks (Kickoff, in chat)",
      status: "todo",
    });
  });

  it("uses an explicit title when the markdown has no heading", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 1 | Only | Ship it |
`;
    expect(parsePlan(body, "Custom title")?.title).toBe("Custom title");
  });

  it("splits done-when into checks without breaking numbers", () => {
    const plan = parsePlan(YAP);
    expect(plan?.phases[1].checks.map((check) => check.text)).toEqual([
      "Open to typing under 1 s",
      "No typing lag at 10,000 words",
      "Sam likes the feel",
    ]);
    expect(plan?.phases[2].checks).toHaveLength(3);
    expect(plan?.phases[3].checks.map((check) => check.text)).toEqual([
      "Each note grows a plant",
      "Everything can be turned off",
    ]);
  });

  it("keeps separators inside brackets in one check", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 4b Previews | PDF and HTML | ✓ A PDF opens page by page; ✓ an HTML file opens sandboxed (project files load; fetch, storage, network and outside files blocked); ✓ one preview at a time [hidden frame, unloads] |
`;
    expect(parsePlan(body)?.phases[0].checks).toEqual([
      { text: "A PDF opens page by page", met: true },
      {
        text: "An HTML file opens sandboxed (project files load; fetch, storage, network and outside files blocked)",
        met: true,
      },
      { text: "One preview at a time [hidden frame, unloads]", met: true },
    ]);
  });

  it("a stray bracket does not swallow the next check", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 1 Keys | Keys | ✓ Press [ to go back; Escape closes the menu |
`;
    expect(parsePlan(body)?.phases[0].checks).toEqual([
      { text: "Press [ to go back", met: true },
      { text: "Escape closes the menu", met: false },
    ]);
  });

  it("in a ticked cell, a comma starts a check only before a mark", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 11b Meters | Meters | ✓ A (smoke a); ✓ B, meter-only x (smoke b; 228 ms, within budget); ✓ C, by button in 44 ms (smokes c, d); status line uses folder |
| 11c Real | Real row | ✓ Codex context meter shows the token report (smoke codex-context); ✓ Cursor bar with Auto and API pools (smoke cursor-usage); ✓ All panel lists every account, meter-only \`codex-3\` as usage only (smoke all-usage; opened in 228 ms on 10 Dec, now 12-16 ms in 8 runs on the stack 16-17 Dec, within its 100 ms budget); ✓ continue in another harness at a limit, by button in 44 ms and automatically in 310 ms (smokes continue-elsewhere, continue-elsewhere-auto); ✓ status line uses the session's account folder (Rust tests) |
`;
    const [mixed, real] = parsePlan(body)?.phases ?? [];
    expect(mixed.checks.map((check) => check.met)).toEqual([true, true, true, false]);
    expect(mixed.checks.map((check) => check.text)).toEqual([
      "A (smoke a)",
      "B, meter-only x (smoke b; 228 ms, within budget)",
      "C, by button in 44 ms (smokes c, d)",
      "Status line uses folder",
    ]);
    expect(real.checks).toHaveLength(5);
    expect(real.checks.every((check) => check.met)).toBe(true);
  });

  it("a mark mid-sentence starts a new check", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 10 CLI | CLI | Changes show within 2 s ✓ \`monocode\` works with no window; ✓ app shows a project in 56 ms |
`;
    expect(parsePlan(body)?.phases[0].checks).toEqual([
      { text: "Changes show within 2 s", met: false },
      { text: "Monocode works with no window", met: true },
      { text: "App shows a project in 56 ms", met: true },
    ]);
  });

  it("a mark inside brackets keeps comma splitting; marks need no space after", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 1 Ticks | Ticks | Shows a tick (✓), saves changes |
| 2 Tight | Tight | ✓Open ✓Save |
| 3 And | And | ✓ Open; and ✓ Save |
| 4 Comma | Comma | ✓Open,✓Save |
`;
    const [ticks, tight, and, comma] = parsePlan(body)?.phases ?? [];
    expect(and.checks).toEqual(tight.checks);
    expect(comma.checks).toEqual(tight.checks);
    expect(ticks.checks.map((check) => check.text)).toEqual([
      "Shows a tick (✓)",
      "Saves changes",
    ]);
    expect(tight.checks).toEqual([
      { text: "Open", met: true },
      { text: "Save", met: true },
    ]);
  });

  it("reads [ ] as an unticked mark and splits ticked cells on ', and'", () => {
    const body = `| Phase | What | Done when |
|---|---|---|
| 1 Boxes | Boxes | [x] Build passes, [ ] Tests pass |
| 2 Tight | Tight | ✓ Build passes;[ ] Tests pass |
| 3 And | And | ✓ A works, and B works |
| 4 Empty | Empty | [x] Build passes, [ ] Tests pass, [ ] |
`;
    const [boxes, tight, and, empty] = parsePlan(body)?.phases ?? [];
    expect(empty.checks).toEqual(boxes.checks);
    const expected = [
      { text: "Build passes", met: true },
      { text: "Tests pass", met: false },
    ];
    expect(boxes.checks).toEqual(expected);
    expect(tight.checks).toEqual(expected);
    expect(and.checks).toEqual([
      { text: "A works", met: true },
      { text: "B works", met: false },
    ]);
  });

  it("splits a Step cell with a colon into name and what", () => {
    const plan = parsePlan(GLOW);
    expect(plan?.phases[0]).toMatchObject({
      id: "0.1",
      name: "Monorepo scaffold",
      what: "pnpm + Turborepo, apps/web",
    });
  });

  it("reads lettered ids, a Status column, notes, ticks and escaped pipes", () => {
    const plan = parsePlan(JOBBIRD);
    expect(plan?.hasStatusColumn).toBe(true);
    expect(plan?.phases[0]).toMatchObject({
      id: "M1",
      name: "Taste loop",
      status: "done",
      statusNote: "Sam, 2 Nov",
    });
    expect(plan?.phases[0].checks[0]).toEqual({
      text: "Your answers change the ranking",
      met: true,
    });
    expect(plan?.phases[1]).toMatchObject({ status: "progress", what: "cap | warn" });
  });

  it("takes the name from the next column when the id column holds only a number", () => {
    const plan = parsePlan(CSTACK);
    expect(plan?.phases.map((phase) => [phase.id, phase.name])).toEqual([
      ["1", "Interfaces doc"],
      ["2", "Find claims.py"],
    ]);
  });

  it("suffixes duplicate parsed phase ids in table order", () => {
    const dup = `# Plan

| Phase | What | Done when |
|---|---|---|
| 1 Alpha | first | Met |
| Phase 1 Beta | second | Met |
| 1 Gamma | third | Met |
| 2 Unique | ok | Met |
`;
    const plan = parsePlan(dup);
    expect(plan?.phases.map((phase) => [phase.id, phase.name])).toEqual([
      ["1", "Alpha"],
      ["1-2", "Beta"],
      ["1-3", "Gamma"],
      ["2", "Unique"],
    ]);
  });

  it("returns null without a roadmap table", () => {
    expect(parsePlan("# Notes\n\nJust text.\n\n| Question | Who |\n|---|---|\n| A | B |\n")).toBeNull();
  });

  it("ignores a roadmap-shaped table inside fenced code blocks", () => {
    const fenced = `# Plan

\`\`\`markdown
| Phase | What | Done when |
|---|---|---|
| 99 | Example only | Not the real plan |
\`\`\`

~~~text
| Step | Done when |
|---|---|
| X | Still ignored |
~~~

| Phase | What | Done when |
|---|---|---|
| 1 | Real phase | Ship it |
`;
    const plan = parsePlan(fenced);
    expect(plan?.phases.map((phase) => phase.id)).toEqual(["1"]);
    expect(plan?.phases[0].name).toBe("Real phase");
  });

  it("uses CommonMark fences: nested shorter close, 4-space indent, unclosed", () => {
    const nested = `# Plan

\`\`\`\`markdown
\`\`\`js
const x = 1;
\`\`\`
| Phase | What | Done when |
|---|---|---|
| 99 | Example only | Ignored |
| Phase | What | Done when |
|---|---|---|
| 98 | Still inside fence | Ignored |
\`\`\`\`

| Phase | What | Done when |
|---|---|---|
| 1 Ship search | find articles | Results load |
| 2 Polish | UI | Ship |
`;
    const plan = parsePlan(nested);
    expect(plan?.phases.map((phase) => [phase.id, phase.name])).toEqual([
      ["1", "Ship search"],
      ["2", "Polish"],
    ]);

    const indented = `    \`\`\`
| Phase | What | Done when |
|---|---|---|
| 1 Real | after an indented line | Met |
`;
    expect(parsePlan(indented)?.phases.map((phase) => phase.id)).toEqual(["1"]);

    const unclosed = `~~~
| Phase | What | Done when |
|---|---|---|
| 1 Hidden | inside | Met |
`;
    expect(parsePlan(unclosed)).toBeNull();

    const sample = `- Example:
    \`\`\`
    | Phase | What | Done when |
    |---|---|---|
    | 99 | Example only | Ignored |
    \`\`\`

| Phase | What | Done when |
|---|---|---|
| 1 Real | work | Done |
`;
    expect(parsePlan(sample)?.phases.map((phase) => phase.id)).toEqual(["1"]);
  });

  it("assigns fallback ids without colliding with explicit ids", () => {
    const mixed = `# Plan

| Phase | What | Done when |
|---|---|---|
| Setup | bootstrap repo | Tests pass |
| 1 Ship search | search UX | Fast results |
| Configure | settings page | Saved |
| 3 Deploy | prod | Live |
`;
    const plan = parsePlan(mixed);
    expect(plan?.phases.map((phase) => [phase.id, phase.name])).toEqual([
      ["2", "Setup"],
      ["1", "Ship search"],
      ["4", "Configure"],
      ["3", "Deploy"],
    ]);
  });

  it("parses MonoCode slot 13 row with status note and semicolon checks", () => {
    const md = `| Phase | What | Done when | Status |
|---|---|---|---|
| 13 Project home and panes | Project home ... | The plan's phases show on project home; checklist steps set by an agent show beside its chat | Not started (build order 6, set 9 Dec) |
`;
    const phase = parsePlan(md)?.phases[0];
    expect(phase).toMatchObject({
      id: "13",
      name: "Project home and panes",
      what: "Project home ...",
      status: "todo",
      statusNote: "build order 6, set 9 Dec",
    });
    expect(phase?.checks).toHaveLength(2);
    expect(phase?.checks.map((check) => check.text)).toEqual([
      "The plan's phases show on project home",
      "Checklist steps set by an agent show beside its chat",
    ]);
  });
});