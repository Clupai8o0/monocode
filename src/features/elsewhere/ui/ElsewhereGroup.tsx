import { useState } from "react";
import { ChevronRight } from "../../../shared/ui/icons";
import { useFeature } from "../../switches/model/featureSwitches";
import { ageLabel, agentLabel, rowKey } from "../model/elsewhere";
import type { ElsewhereSession } from "../model/types";
import { useElsewhere } from "../model/useElsewhere";
import { ElsewhereTranscript } from "./ElsewhereTranscript";

const FOLDED = "monocode.elsewhereFolded";

function readFolded() {
  try {
    return localStorage.getItem(FOLDED) === "1";
  } catch {
    return false;
  }
}

function details(row: ElsewhereSession) {
  const parts = row.state === "handed-over"
    ? ["Handed over", ageLabel(row.updatedAt ?? row.startedAt), row.handoffPath]
    : [agentLabel(row), row.branch];
  return parts.filter(Boolean).join(" · ");
}

type Props = { cwd: string; ownSessionIds: readonly string[]; inset?: boolean };

export function ElsewhereGroup({ cwd, ownSessionIds, inset }: Props) {
  const on = useFeature("elsewhere");
  const { rows, tookMs } = useElsewhere(cwd, ownSessionIds, on);
  const [folded, setFolded] = useState(readFolded);
  const [selected, setSelected] = useState<ElsewhereSession | null>(null);
  if (selected && (selected.projectId !== cwd || !rows.some((row) => row.id === selected.id) || ownSessionIds.includes(selected.id))) {
    setSelected(null);
  }
  if (!rows.length) return null;
  const current = selected && rows.find((row) => row.id === selected.id);

  function toggle() {
    setFolded(!folded);
    try {
      localStorage.setItem(FOLDED, folded ? "0" : "1");
    } catch {
      // Still usable for this window when storage is blocked.
    }
  }

  return (
    <section
      data-elsewhere-group=""
      data-elsewhere-took-ms={tookMs}
      data-elsewhere-over-budget={tookMs >= 200 || undefined}
      className={`mt-3 pb-2 ${inset ? "px-2" : "px-1.5"}`}
    >
      <button
        type="button"
        aria-expanded={!folded}
        onClick={toggle}
        className="flex h-7 w-full items-center gap-1 rounded-md px-2 text-[12px] font-medium text-content/50 hover:text-content/80"
      >
        Elsewhere
        <ChevronRight className={`size-3 ${folded ? "" : "rotate-90"}`} aria-hidden />
      </button>
      {!folded && rows.map((row) => {
        const detail = details(row);
        const running = row.state === "running";
        return (
          <button
            key={rowKey(row)}
            type="button"
            data-elsewhere-row={row.id}
            data-elsewhere-state={row.state}
            aria-haspopup="dialog"
            title={row.note || detail}
            onClick={() => setSelected(row)}
            className={`flex w-full items-start gap-2 rounded-md text-left text-content/80 hover:bg-content/5 hover:text-content focus-visible:ring-1 focus-visible:ring-accent/50 ${inset ? "px-2 py-1" : "px-2.5 py-1.5"}`}
          >
            <span className="grid h-5 w-3 shrink-0 place-items-center">
              {row.state !== "handed-over" && (
                <span
                  role="img"
                  aria-label={running ? "Running" : "Idle"}
                  className={`size-1.5 rounded-full ${running ? "bg-emerald-400 motion-safe:animate-pulse" : "bg-content/30"}`}
                />
              )}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium leading-5">
                {row.name || "Untitled"}
              </span>
              <span className="block truncate text-[12px] leading-4 text-content/50">
                {detail}
              </span>
            </span>
          </button>
        );
      })}
      {current && (
        <ElsewhereTranscript
          // Reopen once a transcript or handoff turns up for a row opened before it existed.
          key={`${rowKey(current)}:${current.hasTranscript}:${current.handoffPath ?? ""}`}
          row={current}
          ownSessionIds={ownSessionIds}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}
