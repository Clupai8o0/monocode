/**
 * Fork feature: Project home. Reads a project's roadmap table from
 * `docs/plan.md` (Kickoff's format, or any table with a Phase/Step column and
 * a "Done when" column) and writes phase status back into the same table, so
 * every chat and agent sees one source of truth.
 *
 * Status lives in an optional Status column: `Built (Phase 1 chat, 8 Nov)`.
 * A done-when check starting with ✓ counts as met.
 */

export type PhaseStatus = "todo" | "progress" | "built" | "blocked" | "done";

export const PHASE_STATUSES: PhaseStatus[] = [
  "todo",
  "progress",
  "built",
  "blocked",
  "done",
];

export const PHASE_STATUS_LABEL: Record<PhaseStatus, string> = {
  todo: "Not started",
  progress: "In progress",
  built: "Built",
  blocked: "Blocked",
  done: "Done",
};

export type PlanCheck = { text: string; met: boolean };

export type PlanPhase = {
  id: string;
  name: string;
  what: string;
  checks: PlanCheck[];
  status: PhaseStatus;
  /** Who set the status and when, from the parentheses after it. */
  statusNote: string;
};

export type Plan = {
  title: string;
  phases: PlanPhase[];
  hasStatusColumn: boolean;
};

/** Where a project's roadmap may live, in the order they are tried. */
export const PLAN_FILES = [
  "docs/plan.md",
  "plan.md",
  "docs/roadmap.md",
  "ROADMAP.md",
];

export const DEFAULT_PLAN_FILE = PLAN_FILES[0];

const ID_HEADERS = /^(phase|step|stage|milestone|#|id|no\.?)$/;
const WHAT_HEADERS = /^(what|change|scope|description|details|goal)$/;
const MET = /^(✓|✔|✅|\[x\])\s*/i;

function plain(text: string): string {
  return text
    .replace(/\*\*|__|`/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\\\|/g, "|")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isRow(line: string): boolean {
  return line.trim().startsWith("|");
}

/** Four spaces or a tab of indent: a code sample (or one nested in a list), never the roadmap. */
function isIndentedCode(line: string): boolean {
  return /^(?: {4}| {0,3}\t)/.test(line);
}

function isSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

/** Cells of a table row; `\|` stays inside a cell. */
export function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) {
    body = body.slice(1);
  }
  if (body.endsWith("|") && !body.endsWith("\\|")) {
    body = body.slice(0, -1);
  }
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

function joinRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`;
}

type Table = {
  header: number;
  rows: number[];
  idCol: number;
  whatCol: number;
  doneCol: number;
  statusCol: number;
};

function headerOf(cells: string[]) {
  const names = cells.map((cell) => plain(cell).toLowerCase());
  return {
    whatCol: names.findIndex((name, i) => i > 0 && WHAT_HEADERS.test(name)),
    doneCol: names.findIndex((name) => name.includes("done when")),
    statusCol: names.findIndex((name) => name === "status"),
    idLike: ID_HEADERS.test(names[0] ?? ""),
  };
}

type OpenFence = { char: "`" | "~"; length: number };

function openingFence(line: string): OpenFence | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  const run = match[1];
  const char = run[0] as "`" | "~";
  const info = match[2].replace(/\s+$/, "");
  if (char === "`" && info.includes("`")) {
    return null;
  }
  return { char, length: run.length };
}

function closingFence(line: string, open: OpenFence): boolean {
  const mark = open.char === "`" ? "`" : "~";
  const pattern = new RegExp(`^ {0,3}\\${mark}{${open.length},}\\s*$`);
  return pattern.test(line);
}

function tableWidth(lines: string[], table: Table): number {
  let width = splitRow(lines[table.header]).length;
  width = Math.max(width, splitRow(lines[table.header + 1]).length);
  for (const row of table.rows) {
    width = Math.max(width, splitRow(lines[row]).length);
  }
  return width;
}

/** The roadmap table: the first one with a "Done when" column, else the first with a Phase/Step column. */
function findTable(lines: string[]): Table | null {
  let fallback: Table | null = null;
  let inFence: OpenFence | null = null;
  for (let i = 0; i + 1 < lines.length; i++) {
    if (inFence) {
      if (closingFence(lines[i], inFence)) {
        inFence = null;
      }
      continue;
    }
    const open = openingFence(lines[i]);
    if (open) {
      inFence = open;
      continue;
    }
    if (isIndentedCode(lines[i]) || !isRow(lines[i]) || !isSeparator(lines[i + 1])) {
      continue;
    }
    const head = headerOf(splitRow(lines[i]));
    const rows: number[] = [];
    let j = i + 2;
    while (j < lines.length && isRow(lines[j]) && !isIndentedCode(lines[j])) {
      rows.push(j);
      j++;
    }
    const table = {
      header: i,
      rows,
      idCol: 0,
      whatCol: head.whatCol,
      doneCol: head.doneCol,
      statusCol: head.statusCol,
    };
    if (head.doneCol >= 0 && (head.idLike || head.doneCol > 0)) {
      return table;
    }
    if (head.idLike && !fallback) {
      fallback = table;
    }
    i = j - 1;
  }
  return fallback;
}

const ID_CELL = /^(?:(?:phase|step|stage|milestone)\s+)?((?:[A-Za-z]{1,2})?\d+(?:\.\d+)*[a-z]?)[.:)]?(?:\s+[-–—·:]?\s*(.*))?$/i;

const CHECK_SEPARATOR = /;\s+|,\s+(?:and\s+)?(?=\D)/g;
// In a cell that ticks its checks, a comma starts a new check only before a
// mark or an "and", so "✓ works, by button in 44 ms" stays one check while
// "✓ A works, and B works" is two; a mark after a space ("within 2 s ✓ next")
// always starts one.
// An unticked box, "[ ]", is a mark too and starts an unmet check.
const MARKED_SEPARATOR =
  /;\s+(?:and\s+)?|;(?=✓|✔|✅|\[[x ]\])|,\s+and\s+|,\s*(?:and\s+)?(?=✓|✔|✅|\[[x ]\])|\s+(?:and\s+)?(?=✓|✔|✅|\[[x ]\])/gi;
const MARK = /(?:^|[\s;,])(?:✓|✔|✅|\[[x ]\])/gi;
const UNMET = /^\[ \]\s*/;
const CLOSER: Record<string, string> = { "(": ")", "[": "]" };

/** Spans between matched (...) or [...] pairs; a stray bracket protects nothing. */
function bracketSpans(body: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const open: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (CLOSER[char]) {
      open.push(i);
    } else if (char === ")" || char === "]") {
      let at = open.length - 1;
      while (at >= 0 && CLOSER[body[open[at]]] !== char) {
        at -= 1;
      }
      if (at >= 0) {
        spans.push([open[at], i]);
        open.length = at;
      }
    }
  }
  return spans;
}

/** Splits at check separators, but never inside a matched (...) or [...]. */
function splitOutsideBrackets(body: string): string[] {
  // One pass marks every position inside a matched pair, so a long cell stays linear.
  const depth = new Int32Array(body.length + 1);
  for (const [from, to] of bracketSpans(body)) {
    depth[from + 1] += 1;
    depth[to] -= 1;
  }
  for (let i = 1; i < depth.length; i += 1) {
    depth[i] += depth[i - 1];
  }
  const inside = (at: number) => depth[at] > 0;
  // A mark inside brackets, "a tick (✓)", does not make the cell a ticked one.
  const marked = [...body.matchAll(MARK)].some((match) => !inside(match.index ?? 0));
  const separator = marked ? MARKED_SEPARATOR : CHECK_SEPARATOR;
  const parts: string[] = [];
  let start = 0;
  for (const match of body.matchAll(separator)) {
    const at = match.index ?? 0;
    if (inside(at)) {
      continue;
    }
    parts.push(body.slice(start, at));
    start = at + match[0].length;
  }
  parts.push(body.slice(start));
  return parts;
}

/** Splits "Open fast, no lag at 10,000 words; Sam likes it" into checks. */
export function splitChecks(text: string): PlanCheck[] {
  const body = plain(text);
  if (!body) {
    return [];
  }
  return splitOutsideBrackets(body)
    .map((part) => part.trim().replace(/^and\s+/i, ""))
    .filter(Boolean)
    .map((part) => {
      const met = MET.test(part);
      const text = part.replace(MET, "").replace(UNMET, "").replace(/[.;,]$/, "").trim();
      return { text: text.charAt(0).toUpperCase() + text.slice(1), met };
    })
    // A bare mark ("✓ Build passes, [ ]") is not a check of its own.
    .filter((check) => check.text.length > 0);
}

/**
 * Checks as project home shows them: a Done phase counts every check as met,
 * so its list ticks itself once the phase is marked done. Built phases keep
 * their marks as written, so a check still open there stays visible. The plan
 * file and chat prompts always keep the ✓ marks as written.
 */
export function shownChecks(phase: PlanPhase): PlanCheck[] {
  if (phase.status !== "done") {
    return phase.checks;
  }
  return phase.checks.map((check) => (check.met ? check : { ...check, met: true }));
}

export function parseStatus(cell: string): {
  status: PhaseStatus;
  note: string;
} {
  const text = plain(cell);
  const note = /\(([^)]*)\)\s*$/.exec(text)?.[1]?.trim() ?? "";
  const word = text.replace(/\([^)]*\)\s*$/, "").trim().toLowerCase();
  let status: PhaseStatus = "todo";
  if (/^(✅\s*)?(done|complete|completed|shipped|merged)\b/.test(word)) {
    status = "done";
  } else if (/^built\b|not merged|in review|^review/.test(word)) {
    status = "built";
  } else if (/^blocked|^waiting|^on hold/.test(word)) {
    status = "blocked";
  } else if (/^(in progress|progress|doing|started|wip|active)\b/.test(word)) {
    status = "progress";
  }
  return { status, note };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** First row keeps its parsed id; later duplicates get `${id}-2`, `${id}-3`, … */
function withUniquePhaseIds(phases: PlanPhase[]): PlanPhase[] {
  const used = new Set<string>();
  return phases.map((phase) => {
    let id = phase.id;
    if (used.has(id)) {
      const base = phase.id;
      let n = 2;
      while (used.has(`${base}-${n}`)) {
        n++;
      }
      id = `${base}-${n}`;
    }
    used.add(id);
    return id === phase.id ? phase : { ...phase, id };
  });
}

function explicitIdFromCell(first: string): string | null {
  const match = ID_CELL.exec(first);
  return match ? match[1] : null;
}

function nextFallbackId(explicitIds: Set<string>, usedFallback: Set<string>): string {
  let n = 1;
  while (explicitIds.has(String(n)) || usedFallback.has(String(n))) {
    n++;
  }
  const id = String(n);
  usedFallback.add(id);
  return id;
}

function phaseFrom(
  cells: string[],
  table: Table,
  explicitIds: Set<string>,
  usedFallback: Set<string>,
): PlanPhase {
  const first = plain(cells[table.idCol] ?? "");
  const whatCell = table.whatCol >= 0 ? plain(cells[table.whatCol] ?? "") : "";
  const match = ID_CELL.exec(first);
  const id = match ? match[1] : nextFallbackId(explicitIds, usedFallback);
  let name = match ? (match[2] ?? "").trim() : first;
  let what = whatCell;
  if (!name) {
    // "# | Change | Why": the id column holds only the number.
    name = whatCell;
    what = "";
  }
  if (!what) {
    const colon = name.indexOf(": ");
    if (colon > 0 && colon < 60) {
      what = name.slice(colon + 2);
      name = name.slice(0, colon);
    }
  }
  const status = table.statusCol >= 0
    ? parseStatus(cells[table.statusCol] ?? "")
    : { status: "todo" as PhaseStatus, note: "" };
  return {
    id,
    name,
    what,
    checks: table.doneCol >= 0 ? splitChecks(cells[table.doneCol] ?? "") : [],
    status: status.status,
    statusNote: status.note,
  };
}

function phasesFromTable(lines: string[], table: Table): PlanPhase[] {
  const explicitIds = new Set<string>();
  for (const row of table.rows) {
    const first = plain(splitRow(lines[row])[table.idCol] ?? "");
    const id = explicitIdFromCell(first);
    if (id) {
      explicitIds.add(id);
    }
  }
  const usedFallback = new Set<string>();
  return withUniquePhaseIds(
    table.rows.map((row) => phaseFrom(splitRow(lines[row]), table, explicitIds, usedFallback)),
  );
}

export function parsePlan(text: string): Plan | null {
  const lines = text.split(/\r?\n/);
  const table = findTable(lines);
  if (!table) {
    return null;
  }
  const phases = phasesFromTable(lines, table).filter((phase) => phase.name);
  if (phases.length === 0) {
    return null;
  }
  const title = lines.find((line) => /^#\s+/.test(line));
  return {
    title: title ? plain(title.replace(/^#\s+/, "")) : "",
    phases,
    hasStatusColumn: table.statusCol >= 0,
  };
}

function cellText(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function baseId(id: string): string {
  return id.replace(/-\d+$/, "");
}

/**
 * The one row named `name`, preferring rows with the same base id. -1 when
 * there is none, or more than one and so no safe pick.
 */
function rowByName(phases: PlanPhase[], phaseId: string, name: string): number {
  const named = phases.flatMap((phase, index) => (phase.name === name ? [index] : []));
  const sameBase = named.filter((index) => baseId(phases[index].id) === baseId(phaseId));
  const pick = sameBase.length ? sameBase : named;
  return pick.length === 1 ? pick[0] : -1;
}

/**
 * Returns `text` with the phase's Status cell set, adding a Status column to
 * the table when it has none. Returns null when the phase is not found.
 */
export function setPhaseStatus(
  text: string,
  phaseId: string,
  status: PhaseStatus,
  note: string,
  name?: string,
): string | null {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const table = findTable(lines);
  if (!table) {
    return null;
  }
  const phases = phasesFromTable(lines, table);
  let rowIndex = phases.findIndex((phase) => phase.id === phaseId);
  if (name !== undefined && (rowIndex < 0 || phases[rowIndex].name !== name)) {
    // The table changed since it was shown: find that phase by its name.
    rowIndex = rowByName(phases, phaseId, name);
  }
  if (rowIndex < 0) {
    return null;
  }
  let statusCol = table.statusCol;
  if (statusCol < 0) {
    statusCol = tableWidth(lines, table);
    const headerCells = splitRow(lines[table.header]);
    while (headerCells.length < statusCol) {
      headerCells.push("");
    }
    headerCells.push("Status");
    lines[table.header] = joinRow(headerCells);
    const sepCells = splitRow(lines[table.header + 1]);
    while (sepCells.length < statusCol) {
      sepCells.push("---");
    }
    sepCells.push("---");
    lines[table.header + 1] = joinRow(sepCells);
  }
  table.rows.forEach((row, i) => {
    const cells = splitRow(lines[row]);
    if (i === rowIndex) {
      while (cells.length < statusCol) {
        cells.push("");
      }
      const label = PHASE_STATUS_LABEL[status];
      cells[statusCol] = note ? `${label} (${cellText(note)})` : label;
    } else if (table.statusCol >= 0) {
      return;
    } else {
      while (cells.length <= statusCol) {
        cells.push("");
      }
    }
    lines[row] = joinRow(cells);
  });
  return lines.join(newline);
}

/** The phase the project is on: the first in progress, else the first not done. */
export function currentPhase(phases: PlanPhase[]): PlanPhase | null {
  return (
    phases.find((phase) => phase.status === "progress") ??
    phases.find((phase) => phase.status !== "done") ??
    null
  );
}

export function doneCount(phases: PlanPhase[]): number {
  return phases.filter((phase) => phase.status === "done").length;
}

/** "8 Nov", for status notes. */
export function shortDate(now: Date = new Date()): string {
  return now.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** The phase a chat title names, e.g. "Phase 2 Full Markdown" or "M1 taste loop". */
export function phaseForTitle(
  title: string,
  phases: PlanPhase[],
): PlanPhase | null {
  const text = title.toLowerCase();
  const byId = /\b(?:phase|step|stage|milestone)\s+([a-z]{0,2}\d+(?:\.\d+)*[a-z]?(?:-\d+)?)\b/i.exec(text)
    ?? /^([a-z]{1,2}\d+(?:\.\d+)*[a-z]?(?:-\d+)?)\b/i.exec(text);
  if (byId) {
    const token = byId[1];
    const exact = phases.find((phase) => phase.id.toLowerCase() === token);
    if (exact) {
      return exact;
    }
    const base = baseId(token);
    const hit = phases.find((phase) => phase.id.toLowerCase() === base);
    if (hit) {
      return hit;
    }
  }
  const named = phases
    .filter((phase) => phase.name.length >= 6)
    .sort((a, b) => b.name.length - a.name.length)
    .find((phase) => {
      // Whole words only, even for names that end in a symbol ("C++ port").
      const pattern = new RegExp(`(?<!\\w)${escapeRegex(phase.name)}(?!\\w)`, "i");
      return pattern.test(title);
    });
  return named ?? null;
}

const STATUS_RULES = `Status is one of: Not started, In progress, Built (works, not merged yet), Blocked, Done. Write who set it and when in brackets, e.g. \`Built (Phase 1 chat, 8 Nov)\`.`;

/** The prompt that asks a project's chat to fill in its roadmap for the Project home. */
export function fillPlanPrompt(planFile: string | null): string {
  const file = planFile ?? DEFAULT_PLAN_FILE;
  const start = planFile
    ? `Update the roadmap table in ${file} so MonoCode's Project home can show it.`
    : `This project has no roadmap yet. Write one in ${file} so MonoCode's Project home can show it. Base it on the README, .claude/handoff.md, git log and the code; keep it to the phases that matter (usually 4 to 10).`;
  return [
    start,
    "",
    "The table needs these columns: `| Phase | What | Done when | Status |`.",
    "- Phase: an id and a short name, e.g. `2 Full Markdown`. Keep the ids that are there.",
    "- Done when: the checks, separated by `; `. Put ✓ before each check that is already met.",
    `- ${STATUS_RULES}`,
    "- Judge status and checks from evidence: git log, merged branches, tests, the handoff and the code. When unsure, leave it Not started and say so.",
    "",
    "Change nothing else in the file. Commit only that file, and only if this repo's CLAUDE.md lets you commit without asking. Reply with the table and anything you were unsure about.",
  ].join("\n");
}

/** The first message of a chat started from a phase card. */
export function startPhasePrompt(planFile: string, phase: PlanPhase): string {
  const checks = phase.checks.map((check) => `- ${check.met ? "✓ " : ""}${check.text}`);
  return [
    `Work on Phase ${phase.id} · ${phase.name} from ${planFile}.`,
    phase.what ? `What: ${phase.what}` : "",
    checks.length ? `Done when:\n${checks.join("\n")}` : "",
    "",
    `Keep its row in ${planFile} current: set Status to In progress now, Built when it works, Done once merged. ${STATUS_RULES} Put ✓ before each done-when check you meet.`,
  ]
    .filter((line, i, all) => line || (i > 0 && all[i - 1]))
    .join("\n");
}
