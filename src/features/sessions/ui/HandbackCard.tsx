import type { HandbackCheck, HandbackMeta } from "../model/sessionHandback";
import { parseRemotePath } from "../../connections/model/remoteProjects";

const CHECK_BADGE: Record<
  HandbackCheck,
  { label: string; className: string }
> = {
  passed: { label: "Check passed", className: "text-emerald-400" },
  failed: { label: "Check failed", className: "text-red-400" },
  "not reported": {
    label: "Check not reported",
    className: "text-content/50",
  },
};

export function HandbackCard({ meta, cwd }: { meta: HandbackMeta; cwd?: string }) {
  const badge = CHECK_BADGE[meta.check];
  const environmentId = cwd && parseRemotePath(cwd)?.environmentId;
  const detail = { sessionId: meta.workerId, ...(environmentId ? { environmentId } : {}) };
  const openTab = () => {
    window.dispatchEvent(
      new CustomEvent("monocode:open-session", { detail }),
    );
  };
  const reviewDiff = () => {
    window.dispatchEvent(
      new CustomEvent("monocode:review-session-diff", { detail }),
    );
  };

  return (
    <div
      data-handback-card
      data-worker-id={meta.workerId}
      className="rounded-lg border border-content/10 bg-content/[0.03] px-3 py-2.5 font-sans text-[12.5px]"
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-[11px] font-medium text-content/45">
          Handback
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-content">
          {meta.title}
        </span>
        <span
          title={meta.checkName || undefined}
          className={`shrink-0 text-[11px] font-medium ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>

      {meta.branch?.trim() || meta.checkDetail ? (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[11.5px] leading-snug text-content/50">
          {meta.branch?.trim() ? (
            <span className="min-w-0 truncate">
              Branch{" "}
              <code className="rounded bg-content/[0.06] px-1 py-0.5 font-mono text-[11px] text-content/70">
                {meta.branch}
              </code>
            </span>
          ) : null}
          {meta.checkDetail ? (
            <span className="min-w-0 break-words">{meta.checkDetail}</span>
          ) : null}
        </div>
      ) : null}

      {meta.changed ? (
        <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-content/75">
          {meta.changed}
        </p>
      ) : null}

      {meta.risks ? (
        <p className="mt-1.5 whitespace-pre-wrap break-words leading-snug text-amber-400/90">
          Risks: {meta.risks}
        </p>
      ) : null}

      {meta.outcome === "failed" || meta.outcome === "stopped" ? (
        <div className="mt-1.5 text-[11.5px] text-content/50">
          {meta.outcome === "failed" ? "Turn failed" : "Turn stopped"}
        </div>
      ) : null}

      <div className="mt-2 flex items-center gap-3">
        <button
          type="button"
          onClick={openTab}
          className="-ml-1.5 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          Open tab
        </button>
        <button
          type="button"
          onClick={reviewDiff}
          className="rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          Review diff
        </button>
      </div>
    </div>
  );
}
