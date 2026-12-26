import { useEffect, useMemo, useState } from "react";
import { prettyCwd } from "../../../shared/lib/paths";
import { RefreshCw } from "../../../shared/ui/icons";
import { knownProjectPaths } from "../../projects/model/recents";
import { loadTabGroupLabels } from "../../workspace/model/tabGroups";
import type { CostReport } from "../data/costReport";
import {
  COST_FAMILIES,
  dailyBars,
  daysAgo,
  formatTokens,
  formatUsd,
  localToday,
  modelLabel,
  projectLabels,
  projectOwner,
  summarize,
  type CostFamily,
} from "../model/costModel";
import { refreshCostIfStale, useCostReport } from "../model/costStore";

// Colours the app already uses elsewhere, so the chart adds no new palette.
const FAMILY_COLOR: Record<CostFamily, string> = {
  fable: "bg-amber-400",
  opus: "bg-sky-400",
  sonnet: "bg-orange-300",
  haiku: "bg-emerald-400",
  gpt: "bg-violet-400",
  other: "bg-content/45",
};

function Swatch({ family }: { family: CostFamily }) {
  return (
    <span
      aria-hidden
      className={`size-2 shrink-0 rounded-[2px] ${FAMILY_COLOR[family]}`}
    />
  );
}

function DailySpend({ bars }: { bars: ReturnType<typeof dailyBars> }) {
  const peak = Math.max(...bars.map((bar) => bar.total));
  const present = COST_FAMILIES.filter((family) =>
    bars.some((bar) =>
      bar.segments.some((segment) => segment.family === family),
    ),
  );
  return (
    <figure aria-label="Daily cost over the last 14 days">
      <figcaption className="mb-1.5 flex flex-wrap items-center gap-x-2 text-[10px] text-content/65">
        {present.map((family) => (
          <span key={family} className="flex items-center gap-1 capitalize">
            <Swatch family={family} />
            {family === "gpt" ? "GPT" : family}
          </span>
        ))}
      </figcaption>
      <div className="flex h-[76px] gap-1">
        {bars.map((bar) => {
          const details = [
            `${bar.label} · ${formatUsd(bar.total)}`,
            ...bar.segments.map(
              ({ family, usd }) => `${family} ${formatUsd(usd)}`,
            ),
          ].join("\n");
          return (
            <div
              key={bar.date}
              role="img"
              aria-label={details}
              title={details}
              className="flex min-w-0 flex-1 flex-col-reverse overflow-hidden rounded-t-[3px] hover:bg-content/5"
            >
              {bar.segments.length === 0 ? (
                <div className="h-0.5 rounded-full bg-content/10" />
              ) : (
                bar.segments.map(({ family, usd }, index) => (
                  <div
                    key={family}
                    className={`min-h-px ${FAMILY_COLOR[family]} ${index === bar.segments.length - 1 ? "rounded-t-[3px]" : ""}`}
                    style={{ height: `${(usd / peak) * 100}%` }}
                  />
                ))
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-content/55">
        <span>{bars[0].label}</span>
        <span>Today</span>
      </div>
    </figure>
  );
}

function Price({ usd }: { usd: number | null }) {
  return usd === null ? (
    <span className="text-content/55">plan</span>
  ) : (
    <span className="font-medium text-content">{formatUsd(usd)}</span>
  );
}

function Models({
  models,
}: {
  models: ReturnType<typeof summarize>["models"];
}) {
  return (
    <table className="w-full whitespace-nowrap text-right text-content/70 [&_td]:py-0.5 [&_th]:font-normal [&_tr>:not(:first-child)]:pl-2">
      <thead className="text-[10px] text-content/55">
        <tr>
          <th scope="col" className="text-left">
            <span className="text-[12px] font-medium text-content">Models</span>
          </th>
          <th scope="col" title="Uncached input tokens">
            In
          </th>
          <th scope="col" title="Output tokens">
            Out
          </th>
          <th scope="col">Cache read</th>
          <th scope="col">Saved</th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>
        {models.map((row) => (
          <tr key={row.model} data-cost-model={row.model}>
            <th scope="row" className="w-full max-w-0 text-left">
              <span className="flex items-center gap-1.5" title={row.model}>
                <Swatch family={row.family} />
                <span className="truncate text-content">
                  {modelLabel(row.model)}
                </span>
              </span>
            </th>
            <td>{formatTokens(row.inputTokens)}</td>
            <td>{formatTokens(row.outputTokens)}</td>
            <td>{formatTokens(row.cacheReadTokens)}</td>
            <td>{row.usd === null ? "–" : formatUsd(row.savedUsd)}</td>
            <td>
              <Price usd={row.usd} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SpendRow({
  label,
  title,
  usd,
  planTokens,
  ...data
}: {
  label: string;
  title?: string;
  usd: number | null;
  planTokens: number;
  "data-cost-account"?: string;
  "data-cost-project"?: string;
}) {
  return (
    <div {...data} className="flex items-center gap-2">
      <dt className="mr-auto truncate text-content/80" title={title}>
        {label}
      </dt>
      {planTokens > 0 ? (
        <dd className="shrink-0 text-content/60">
          {formatTokens(planTokens)} {usd === null ? "tokens" : "plan tokens"}
        </dd>
      ) : null}
      <dd>
        <Price usd={usd} />
      </dd>
    </div>
  );
}

const TOP_PROJECTS = 6;

function Projects({
  projects,
}: {
  projects: ReturnType<typeof summarize>["projects"];
}) {
  const [expanded, setExpanded] = useState(false);
  const labels = useMemo(
    () =>
      projectLabels(
        projects.flatMap(({ project }) => project ?? []),
        loadTabGroupLabels(),
      ),
    [projects],
  );
  // Hiding a single row would take as much room as showing it.
  const folds = projects.length > TOP_PROJECTS + 1;
  const shown =
    folds && !expanded ? projects.slice(0, TOP_PROJECTS) : projects;
  return (
    <section>
      <h3 className="mb-1 text-[12px] font-medium">Projects</h3>
      <dl className="space-y-1">
        {shown.map(({ project, usd, planTokens }) => (
          <SpendRow
            key={project ?? ""}
            data-cost-project={project ?? ""}
            label={project ? (labels.get(project) ?? project) : "Other folders"}
            title={
              project
                ? prettyCwd(project)
                : "Temporary folders, your home folder and app folders"
            }
            usd={usd}
            planTokens={planTokens}
          />
        ))}
      </dl>
      {folds ? (
        <button
          type="button"
          data-cost-projects-more=""
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="mt-1 rounded text-content/55 hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
        >
          {expanded ? "Show less" : `Show ${projects.length - TOP_PROJECTS} more`}
        </button>
      ) : null}
    </section>
  );
}

function ScanNotes({
  report,
  loading,
}: {
  report: CostReport;
  loading: boolean;
}) {
  const { scan, unpriced, unreadable } = report;
  return (
    <div className="space-y-0.5 text-[10px] leading-4 text-content/55 [overflow-wrap:anywhere]">
      {unpriced.length > 0 ? (
        <p>Unpriced models: {unpriced.join(", ")}</p>
      ) : null}
      <p>Not counted: Cursor (it reports no token counts)</p>
      {unreadable > 0 ? (
        <p>
          Could not read {unreadable}{" "}
          {unreadable === 1 ? "file or folder" : "files or folders"}.
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <p
          data-cost-scan-ms={scan.ms}
          data-cost-files-read={scan.filesRead}
          data-cost-scan-ok={scan.ms < 2_000}
        >
          Scanned {scan.filesTotal} {scan.filesTotal === 1 ? "file" : "files"}{" "}
          in {scan.ms} ms, re-read {scan.filesRead}
        </p>
        <button
          type="button"
          data-cost-rescan=""
          title="Refresh cost"
          aria-label="Refresh cost"
          disabled={loading}
          onClick={() => void refreshCostIfStale(0, true)}
          className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
        >
          <RefreshCw
            className={`size-3.5 ${loading ? "motion-safe:animate-spin" : ""}`}
            strokeWidth={1.75}
            aria-hidden
          />
        </button>
      </div>
    </div>
  );
}

function CostView({ report }: { report: CostReport }) {
  const [period, setPeriod] = useState<"day" | "week">("day");
  const today = localToday();
  const ownerOf = useMemo(() => projectOwner(knownProjectPaths()), [report]);
  const { usd, savedUsd, planTokens, models, accounts, projects } = useMemo(
    () =>
      summarize(
        report.rows,
        period === "day" ? today : daysAgo(today, 6),
        today,
        ownerOf,
      ),
    [report, period, today, ownerOf],
  );
  const bars = useMemo(
    () => dailyBars(report.rows, today, 14),
    [report, today],
  );
  const logins = useMemo(
    () => new Map(report.accounts.map((account) => [account.key, account])),
    [report],
  );

  return (
    <>
      <div>
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-content/60">
              {period === "day" ? "Today" : "Last 7 days"} at API prices,
              estimate
            </p>
            <h2 className="mt-0.5 text-[28px] font-semibold leading-tight tracking-[-0.02em]">
              {formatUsd(usd)}
            </h2>
          </div>
          <div
            role="group"
            aria-label="Cost period"
            className="flex rounded-lg bg-content/5 p-0.5"
          >
            {(["day", "week"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                data-cost-period={choice}
                aria-pressed={period === choice}
                onClick={() => setPeriod(choice)}
                className={`h-6 rounded-md px-2 focus-visible:outline-2 focus-visible:outline-accent ${
                  period === choice
                    ? "bg-content/10 font-medium text-content"
                    : "text-content/55 hover:text-content"
                }`}
              >
                {choice === "day" ? "Day" : "Week"}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap justify-between gap-x-2 text-content/60">
          {planTokens > 0 ? (
            <span>{formatTokens(planTokens)} plan tokens</span>
          ) : null}
          {savedUsd > 0 ? (
            <span>Saved by cache {formatUsd(savedUsd)}</span>
          ) : null}
        </div>
      </div>
      <DailySpend bars={bars} />
      {models.length ? (
        <>
          <Projects projects={projects} />
          <Models models={models} />
          <section>
            <h3 className="mb-1 text-[12px] font-medium">Accounts</h3>
            <dl className="space-y-1">
              {accounts.map((row) => {
                const login = logins.get(row.account);
                return (
                  <SpendRow
                    key={row.account}
                    data-cost-account={row.account}
                    label={login?.label ?? row.account}
                    title={login?.dir}
                    usd={row.usd}
                    planTokens={row.planTokens}
                  />
                );
              })}
            </dl>
          </section>
        </>
      ) : (
        <p className="text-content/60">
          {period === "day"
            ? "No usage today."
            : "No usage in the last 7 days."}
        </p>
      )}
    </>
  );
}

export function CostPanel() {
  const { report, loading, error } = useCostReport();
  useEffect(() => {
    void refreshCostIfStale(60_000, true);
  }, []);
  return (
    <div data-cost-panel="" className="flex flex-col gap-3 tabular-nums">
      {report ? <CostView report={report} /> : null}
      {report ? <ScanNotes report={report} loading={loading} /> : null}
      {error ? (
        <div role="alert" className="flex items-center gap-2 text-content/65">
          <p className="min-w-0 flex-1 break-words">
            Could not refresh cost. {error}
          </p>
          {!report ? (
            <button
              type="button"
              className="rounded-md bg-content/10 px-2 py-1 hover:bg-content/15"
              onClick={() => void refreshCostIfStale(0, true)}
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : !report ? (
        <p role="status" className="py-6 text-center text-content/60">
          {loading ? "Reading transcripts…" : "Waiting for the first scan…"}
        </p>
      ) : null}
    </div>
  );
}
