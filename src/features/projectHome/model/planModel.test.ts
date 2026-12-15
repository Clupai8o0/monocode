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