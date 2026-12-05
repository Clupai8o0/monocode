import { useEffect, useState } from "react";
import type { AgentJob } from "../model/session";
import { formatJobElapsed } from "../model/usageMeters";
import { powerTimer } from "../../power/model/powerTimers";
import { Bot, CircleDot, Square, Terminal } from "../../../shared/ui/icons";

const KIND_ICON = {
  shell: Terminal,
  agent: Bot,
  other: CircleDot,
} as const;

const KIND_LABEL = {
  shell: "Shell",
  agent: "Agent",
  other: "Job",
} as const;

/**
 * Background jobs the agent still runs, just above the composer. Jobs belong
 * to the session, so the chat stays free while they run; each has its own
 * Stop. Renders nothing without jobs, so the clock only runs while it shows.
 */
export function JobsStrip({
  jobs,
  onStopJob,
}: {
  jobs?: readonly AgentJob[];
  onStopJob?: (jobId: string) => void;
}) {
  if (!jobs || jobs.length === 0) return null;
  return <JobsList jobs={jobs} onStopJob={onStopJob} />;
}

function JobsList({
  jobs,
  onStopJob,
}: {
  jobs: readonly AgentJob[];
  onStopJob?: (jobId: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // One clock for every row; power saving stretches the gap (powerClock).
  useEffect(() => powerTimer(() => setNow(Date.now()), 1000, "clock"), []);

  // A job that left the list is done stopping; forget it so the set stays small.
  useEffect(() => {
    setStopping((current) => {
      if (current.size === 0) return current;
      const live = new Set(jobs.map((job) => job.id));
      const kept = [...current].filter((id) => live.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [jobs]);

  const stop = (jobId: string) => {
    setStopping((current) => new Set(current).add(jobId));
    onStopJob?.(jobId);
  };

  return (
    <section
      aria-label="Running in background"
      data-jobs-strip
      className="px-2 pb-1.5 text-content/55"
    >
      <div className="rounded-[10px] border border-content/10 bg-content/3 px-2.5 py-1">
        <div className="flex h-6 items-center gap-1.5 text-[11px] text-content/50">
          <span>Running in background</span>
          <span className="text-content/35 tabular-nums">{jobs.length}</span>
        </div>
        {jobs.map((job) => {
          const Icon = KIND_ICON[job.kind] ?? CircleDot;
          const isStopping = stopping.has(job.id);
          return (
            <div
              key={job.id}
              data-job-row={job.id}
              className="flex min-h-7 items-center gap-2.5 text-[12px]"
            >
              <span
                role="img"
                aria-label={KIND_LABEL[job.kind] ?? KIND_LABEL.other}
                className="grid shrink-0 text-content/35"
              >
                <Icon className="size-3.5" />
              </span>
              <span
                className="min-w-0 flex-1 truncate text-content/75"
                title={job.description}
              >
                {job.description}
              </span>
              <span
                data-job-elapsed
                className="shrink-0 text-[11px] text-content/40 tabular-nums"
              >
                {formatJobElapsed(now - job.startedAt)}
              </span>
              {onStopJob ? (
                <button
                  type="button"
                  aria-label={`Stop ${job.description}`}
                  title={isStopping ? "Stopping this job" : "Stop this job"}
                  disabled={isStopping}
                  onClick={() => stop(job.id)}
                  className="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-content/50 transition-colors hover:bg-content/8 hover:text-content/90 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
                >
                  {isStopping ? null : <Square className="size-3" />}
                  {isStopping ? "Stopping…" : "Stop"}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
