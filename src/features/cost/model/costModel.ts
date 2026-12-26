import { pathKey, projectKey, projectName } from "../../../shared/lib/paths";
import type { CostRow } from "../data/costReport";

export const COST_FAMILIES = [
  "fable",
  "opus",
  "sonnet",
  "haiku",
  "gpt",
  "other",
] as const;
export type CostFamily = (typeof COST_FAMILIES)[number];

const DAY_SECONDS = 86_400;

export function localToday(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Do calendar arithmetic on date keys so 23- and 25-hour days count once. */
export function daysAgo(date: string, days: number): string {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  return new Date(midnight - days * DAY_SECONDS * 1000)
    .toISOString()
    .slice(0, 10);
}

/** Offset in seconds at each transition, including the local midnight before the window. */
export function zoneOffsets(now: number, days: number): [number, number][] {
  const offsetAt = (at: number) =>
    -new Date(at * 1000).getTimezoneOffset() * 60;
  const end = Math.floor(now / 1000);
  const start = end - (days + 1) * DAY_SECONDS;
  let offset = offsetAt(start);
  const offsets: [number, number][] = [[start, offset]];
  for (let day = start; day < end; day += DAY_SECONDS) {
    let high = day + DAY_SECONDS;
    const next = offsetAt(high);
    if (next === offset) {
      continue;
    }
    // The scan can start at any minute, and some zones change by half an hour.
    let low = day;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (offsetAt(mid) === offset) {
        low = mid;
      } else {
        high = mid;
      }
    }
    offsets.push([high, next]);
    offset = next;
  }
  return offsets;
}

type Totals = {
  usd: number | null;
  planTokens: number;
};

function addPrice(total: Totals, row: CostRow, planTokens: number) {
  if (row.usd !== null) {
    total.usd = (total.usd ?? 0) + row.usd;
  }
  total.planTokens += planTokens;
}

function bySpend(a: Totals, b: Totals): number {
  return (b.usd ?? -1) - (a.usd ?? -1) || b.planTokens - a.planTokens;
}

type ModelTotal = Omit<CostRow, "date" | "account" | "project" | "harness"> &
  Totals;
type AccountTotal = Totals & { account: string };
type ProjectTotal = Totals & { project: string | null };

/**
 * One project in the app can hold several repos (an app folder with `ios` and
 * `server` inside), so a repo counts under the closest project the app knows.
 */
export function projectOwner(known: readonly string[]) {
  const paths = new Map(known.map((path) => [pathKey(path), path]));
  const owners = new Map<string, string>();
  return (project: string): string => {
    let owner = owners.get(project);
    if (owner === undefined) {
      let folder = pathKey(project);
      while (folder && !paths.has(folder)) {
        folder = folder.slice(0, Math.max(0, folder.lastIndexOf("/")));
      }
      owner = paths.get(folder) ?? project;
      owners.set(project, owner);
    }
    return owner;
  };
}

/** The name given in the app, else the folder's, with its parent where two share one. */
export function projectLabels(
  projects: readonly string[],
  renamed: Record<string, string> = {},
) {
  const uses = new Map<string, number>();
  for (const project of projects) {
    const name = projectName(project);
    uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  return new Map(
    projects.map((project) => {
      const name = projectName(project);
      const parent = pathKey(project).split("/").slice(-2, -1)[0];
      const shared = (uses.get(name) ?? 0) > 1 && parent;
      return [
        project,
        renamed[projectKey(project)]?.trim() ||
          (shared ? `${parent}/${name}` : name),
      ];
    }),
  );
}

/** Rust has already deduplicated calls. Every row in this inclusive range counts. */
export function summarize(
  rows: readonly CostRow[],
  from: string,
  to: string,
  ownerOf: (project: string) => string = (project) => project,
) {
  const models = new Map<string, ModelTotal>();
  const accounts = new Map<string, AccountTotal>();
  const projects = new Map<string | null, ProjectTotal>();
  let usd = 0;
  let savedUsd = 0;
  let planTokens = 0;

  for (const row of rows) {
    if (row.date < from || row.date > to) {
      continue;
    }
    const tokens =
      row.usd === null
        ? row.inputTokens +
          row.outputTokens +
          row.cacheReadTokens +
          row.cacheWriteTokens
        : 0;
    usd += row.usd ?? 0;
    savedUsd += row.savedUsd;
    planTokens += tokens;

    const model = models.get(row.model) ?? {
      model: row.model,
      family: row.family,
      usd: null,
      savedUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      calls: 0,
      planTokens: 0,
    };
    addPrice(model, row, tokens);
    model.savedUsd += row.savedUsd;
    model.inputTokens += row.inputTokens;
    model.outputTokens += row.outputTokens;
    model.cacheReadTokens += row.cacheReadTokens;
    model.cacheWriteTokens += row.cacheWriteTokens;
    model.calls += row.calls;
    models.set(row.model, model);

    const account = accounts.get(row.account) ?? {
      account: row.account,
      usd: null,
      planTokens: 0,
    };
    addPrice(account, row, tokens);
    accounts.set(row.account, account);

    // A build from before projects were recorded sends none.
    const owner = row.project ? ownerOf(row.project) : null;
    const project = projects.get(owner) ?? {
      project: owner,
      usd: null,
      planTokens: 0,
    };
    addPrice(project, row, tokens);
    projects.set(owner, project);
  }
  return {
    usd,
    savedUsd,
    planTokens,
    models: [...models.values()].sort(
      (a, b) => bySpend(a, b) || a.model.localeCompare(b.model),
    ),
    accounts: [...accounts.values()].sort(
      (a, b) => bySpend(a, b) || a.account.localeCompare(b.account),
    ),
    projects: [...projects.values()].sort(
      (a, b) =>
        Number(a.project === null) - Number(b.project === null) ||
        bySpend(a, b) ||
        (a.project ?? "").localeCompare(b.project ?? ""),
    ),
  };
}

export function dailyBars(
  rows: readonly CostRow[],
  today: string,
  count: number,
) {
  const dates = new Map<string, Map<CostFamily, number>>();
  for (let i = count - 1; i >= 0; i--) {
    dates.set(daysAgo(today, i), new Map());
  }
  for (const { date, family, usd } of rows) {
    const bar = dates.get(date);
    if (bar && usd !== null && usd > 0) {
      bar.set(family, (bar.get(family) ?? 0) + usd);
    }
  }
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return Array.from(dates, ([date, amounts]) => {
    const segments = COST_FAMILIES.flatMap((family) => {
      const usd = amounts.get(family);
      return usd ? [{ family, usd }] : [];
    });
    return {
      date,
      label: formatter.format(Date.parse(date)),
      segments,
      total: segments.reduce((sum, segment) => sum + segment.usd, 0),
    };
  });
}

export function formatUsd(usd: number): string {
  return usd >= 100
    ? `$${Math.round(usd).toLocaleString("en-US")}`
    : `$${usd.toFixed(2)}`;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) {
    return `${(tokens / 1_000_000_000).toFixed(1)}B`;
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(tokens);
}

export function modelLabel(model: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  if (!match) {
    return model;
  }
  const [, family, major, minor] = match;
  const name = family[0].toUpperCase() + family.slice(1);
  return `${name} ${major}${minor ? `.${minor}` : ""}`;
}
