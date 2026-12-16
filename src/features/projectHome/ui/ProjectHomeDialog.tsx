import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { Check, CircleDashed } from "../../../shared/ui/icons";
import { PHASE_STATUS_LABEL } from "../model/planModel";
import { useReadyItems } from "../model/readyList";
import { usePlan } from "../model/usePlan";
import type { PhaseStatus, PlanPhase } from "../model/types";
import { planPathLabel } from "./planPathLabel";
import { ReadyList } from "./ReadyList";

const STATUS_CHIP: Record<PhaseStatus, string> = {
  done: "bg-emerald-500/15 text-emerald-400",
  built: "bg-emerald-500/15 text-emerald-400",
  progress: "bg-accent/15 text-accent",
  blocked: "bg-red-500/15 text-red-400",
  todo: "bg-content/8 text-content/55",
};

type Props = {
  project: string;
  name: string;
  onClose: () => void;
  onOpenModels?: () => void;
};

export function ProjectHomeDialog({
  project,
  name,
  onClose,
  onOpenModels,
}: Props) {
  const planState = usePlan(project);
  const readyItems = useReadyItems(project);

  return (
    <Modal
      title={name}
      description="Project home"
      size="lg"
      onClose={onClose}
    >
      <div
        data-project-home
        className="flex max-h-[70vh] flex-col gap-6 overflow-y-auto p-4 font-sans text-[12.5px]"
      >
        <section>
          <h3 className="text-[13px] font-semibold text-content">Plan</h3>
          <div className="mt-3">
            <PlanSection state={planState} project={project} />
          </div>
        </section>

        <section>
          <h3 className="text-[13px] font-semibold text-content">
            Ready to start
          </h3>
          <div className="mt-3">
            {readyItems.length === 0 ? (
              <p className="text-content/55">
                Nothing waiting. Leads add work here with sessions.suggest.
              </p>
            ) : (
              <ReadyList items={readyItems} />
            )}
          </div>
        </section>

        {onOpenModels ? (
          <div className="pt-1">
            <button
              type="button"
              onClick={onOpenModels}
              className="rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              Models for this project…
            </button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function PlanSection({
  state,
  project,
}: {
  state: ReturnType<typeof usePlan>;
  project: string;
}) {
  if (state.status === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="h-14 animate-pulse rounded-lg bg-content/5"
          />
        ))}
      </div>
    );
  }
  if (state.status === "none") {
    return (
      <p className="text-content/55">
        No plan yet. Add a roadmap table to docs/plan.md (Phase | What | Done
        when | Status).
      </p>
    );
  }
  if (state.plan === null) {
    return (
      <p className="text-content/55">
        {state.path} has no roadmap table.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[11px] text-content/45" title={state.path}>
        {planPathLabel(state.path, project)}
      </p>
      {state.plan.phases.map((phase) => (
        <PlanPhaseRow key={phase.id} phase={phase} />
      ))}
    </div>
  );
}

function PlanPhaseRow({ phase }: { phase: PlanPhase }) {
  const [expanded, setExpanded] = useState(false);
  const whatClamped = !expanded;

  return (
    <article
      data-plan-phase={phase.id}
      className="flex flex-col gap-1.5"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-semibold text-content">{phase.name}</span>
        <span
          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CHIP[phase.status]}`}
        >
          {PHASE_STATUS_LABEL[phase.status]}
        </span>
        {phase.statusNote ? (
          <span className="text-[11.5px] text-content/50">
            {phase.statusNote}
          </span>
        ) : null}
      </div>
      {phase.what ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className={`text-left text-[12px] leading-relaxed text-content/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
            whatClamped ? "line-clamp-2" : ""
          }`}
        >
          {phase.what}
        </button>
      ) : null}
      {phase.checks.length > 0 ? (
        <ul className="mt-0.5 flex flex-col gap-1 pl-0.5">
          {phase.checks.map((check, index) => (
            <li
              key={`${phase.id}-${index}`}
              className="flex items-start gap-2 text-[12px] text-content/70"
            >
              {check.met ? (
                <Check
                  className="mt-0.5 size-3.5 shrink-0 text-emerald-400"
                  strokeWidth={2}
                  aria-hidden
                />
              ) : (
                <CircleDashed
                  className="mt-0.5 size-3.5 shrink-0 text-content/40"
                  strokeWidth={1.75}
                  aria-hidden
                />
              )}
              <span className={check.met ? "text-content/50" : undefined}>
                {check.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}