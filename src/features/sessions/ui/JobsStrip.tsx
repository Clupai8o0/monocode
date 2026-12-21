import { useEffect, useReducer, useState } from "react";
import type { AgentJob, ModelRun } from "../model/session";
import { liveModelRuns, modelRunLabel } from "../model/modelRuns";
import { formatJobElapsed } from "../model/usageMeters";
import { powerTimer } from "../../power/model/powerTimers";
import {
  Bot,
  CircleDot,
  Sparkles,
  Square,
  Terminal,
} from "../../../shared/ui/icons";

const KIND_ICON = {
  shell: Terminal,
  agent: Bot,
  other: CircleDot,
} as const;

/** A stop Claude never confirmed: offer Stop again after this long. */
export const JOB_STOP_RETRY_MS = 10_000;

const KIND_LABEL = {
  shell: "Shell",
  agent: "Agent",
  other: "Job",
} as const;

const TASK_LABEL = {
  review: "reviewing",
  build: "building",
  ask: "working",
} as const;

/** Provider jobs can be stopped. Outside models only report their status. */
export function JobsStrip({
  jobs = [],
  runs,
  onStopJob,
}: {
  jobs?: readonly AgentJob[];
  runs?: readonly ModelRun[];
  onStopJob?: (jobId: string) => void;
}) {
  if (!jobs.length && !runs?.length) return null;
  return <JobsList jobs={jobs} runs={runs} onStopJob={onStopJob} />;
}

function JobsList({
  jobs,
  runs,
  onStopJob,
}: {
  jobs: readonly AgentJob[];
  runs?: readonly ModelRun[];
  onStopJob?: (jobId: string) => void;
}) {
  const [, tick] = useReducer((value: number) => value + 1, 0);
  const now = Date.now();
  const liveRuns = liveModelRuns(runs, now);
  const count = jobs.length + liveRuns.length;
  const visible = count > 0;
  // When each Stop was pressed. A job that outlives JOB_STOP_RETRY_MS after
  // it (a refused or lost stop) gets its Stop button back.
  const [stopping, setStopping] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  // One clock for every row; power saving stretches the gap (powerClock).
  useEffect(() => {
    if (visible) return powerTimer(tick, 1000, "clock");
  }, [visible]);

  // A job that left the list is done stopping; forget it so the set stays small.
  useEffect(() => {
    setStopping((current) => {
      if (current.size === 0) return current;
      const live = new Set(jobs.map((job) => job.id));
      const kept = [...current].filter(([id]) => live.has(id));
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [jobs]);

  if (!visible) return null;

  const stop = (jobId: string) => {
    const at = Date.now();
    setStopping((current) => new Map(current).set(jobId, at));
    onStopJob?.(jobId);
  };

  return (
    <section
      aria-label="Running in background"
      data-jobs-strip
      className="px-2 pb-1.5 text-content/55"
    >
      <div className="max-h-[min(200px,30vh)] overflow-y-auto overscroll-contain rounded-[10px] border border-content/10 bg-content/3 px-2.5 py-1">
        <div className="flex h-6 items-center gap-1.5 text-[11px] text-content/50">
          <span>Running in background</span>
          <span className="text-content/35 tabular-nums">{count}</span>
        </div>
        {jobs.map((job) => {
          const Icon = KIND_ICON[job.kind] ?? CircleDot;
          const stoppedAt = stopping.get(job.id);
          const isStopping =
            stoppedAt !== undefined && now - stoppedAt < JOB_STOP_RETRY_MS;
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
        {liveRuns.map((run) => (
          <div
            key={run.id}
            data-model-run={run.id}
            className="flex min-h-7 items-center gap-2.5 text-[12px]"
          >
            <span
              role="img"
              aria-label="Model"
              className="grid shrink-0 text-content/35"
            >
              <Sparkles className="size-3.5" />
            </span>
            <span
              className="min-w-0 flex-1 truncate text-content/75"
              title={run.route}
            >
              {modelRunLabel(run.route)}
              <span className="text-content/40"> · {TASK_LABEL[run.task]}</span>
            </span>
            <span
              data-job-elapsed
              className="shrink-0 text-[11px] text-content/40 tabular-nums"
            >
              {formatJobElapsed(now - run.startedAt)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
