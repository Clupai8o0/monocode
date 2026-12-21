import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "../../../shared/ui/icons";
import type { CostReport } from "../data/costReport";
import {
  COST_FAMILIES,
  dailyBars,
  daysAgo,
  formatTokens,
  formatUsd,
  localToday,
  modelLabel,
  summarize,
  type CostFamily,
} from "../model/costModel";
import { refreshCostIfStale, useCostReport } from "../model/costStore";

const FAMILY_COLOR: Record<CostFamily, string> = {
  fable: "bg-[#bc7a00] dark:bg-[#e2a322]",
  opus: "bg-[#2a78d6] dark:bg-[#529cf0]",
  sonnet: "bg-[#cf5022] dark:bg-[#ed7545]",
  haiku: "bg-[#12835b] dark:bg-[#26b382]",
  gpt: "bg-[#7852c8] dark:bg-[#ac91ee]",
  other: "bg-[#737982] dark:bg-[#929aa6]",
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
      <p>Not counted: Cursor, Antigravity, Grok (no local token counts)</p>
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
          onClick={() => void refreshCostIfStale(0)}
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
  const { usd, savedUsd, planTokens, models, accounts } = useMemo(
    () =>
      summarize(
        report.rows,
        period === "day" ? today : daysAgo(today, 6),
        today,
      ),
    [report, period, today],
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
          <Models models={models} />
          <section>
            <h3 className="mb-1 text-[12px] font-medium">Accounts</h3>
            <dl className="space-y-1">
              {accounts.map((row) => {
                const login = logins.get(row.account);
                return (
                  <div
                    key={row.account}
                    data-cost-account={row.account}
                    className="flex items-center gap-2"
                  >
                    <dt
                      className="mr-auto truncate text-content/80"
                      title={login?.dir}
                    >
                      {login?.label ?? row.account}
                    </dt>
                    {row.planTokens > 0 ? (
                      <dd className="shrink-0 text-content/60">
                        {formatTokens(row.planTokens)}{" "}
                        {row.usd === null ? "tokens" : "plan tokens"}
                      </dd>
                    ) : null}
                    <dd>
                      <Price usd={row.usd} />
                    </dd>
                  </div>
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
    void refreshCostIfStale(60_000);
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
              onClick={() => void refreshCostIfStale(0)}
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
