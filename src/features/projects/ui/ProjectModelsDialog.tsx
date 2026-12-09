import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { LAYER } from "../../../shared/lib/layers";
import { projectName } from "../../../shared/lib/paths";
import { X } from "../../../shared/ui/icons";
import { operatorProject, type OperatorPolicy } from "../../agent-app/model/operatorPolicy";
import { windowModelAvailability, windowProjectClient } from "../../orchestration/model/modelAvailability";
import {
  projectModelRows,
  type ProjectModelRow,
} from "../../orchestration/model/projectModels";
import { modelsFor } from "../../sessions/model/models";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";

type Props = {
  path: string;
  name?: string;
  policy: OperatorPolicy;
  onClose: () => void;
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal listing every model and whether it can run in this project right now.
 */
export function ProjectModelsDialog({ path, name, policy, onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const titleId = `${uid}-title`;

  // The path as written first, then its real location (symlinks resolved).
  const [client, setClient] = useState(() => operatorProject(policy, path).client);
  useEffect(() => {
    let live = true;
    void windowProjectClient(policy, path).then((value) => {
      if (live) setClient(value);
    });
    return () => {
      live = false;
    };
  }, [policy, path]);

  const [, setCatalogsRead] = useState(0);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  // Installed harnesses whose model list was never read would show no rows.
  useEffect(() => {
    let live = true;
    const unread = HARNESSES.filter(
      (harness) => isHarnessAvailable(harness) && modelsFor(harness).length === 0,
    );
    if (unread.length === 0) return;
    void refreshHarnessCatalogs(unread)
      .catch(() => undefined)
      .then(() => {
        if (live) setCatalogsRead((count) => count + 1);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [
        ...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey) {
        if (
          document.activeElement === first ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          event.preventDefault();
          last.focus();
        }
      } else if (
        document.activeElement === last ||
        !dialogRef.current.contains(document.activeElement)
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const all = HARNESSES.map((harness) => ({
    harness,
    installed: isHarnessAvailable(harness),
    models: modelsFor(harness).map((model) => ({
      id: model.id,
      name: model.name,
    })),
  }));
  const availability = windowModelAvailability(path, client);
  const rows = projectModelRows(all, availability);

  const groups: {
    harness: HarnessId;
    title: string;
    rows: ProjectModelRow[];
  }[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.harness === row.harness) {
      last.rows.push(row);
    } else {
      groups.push({ harness: row.harness, title: row.title, rows: [row] });
    }
  }

  const displayName = name ?? projectName(path);

  return createPortal(
    <div
      data-project-models-dialog=""
      className="fixed inset-0"
      style={{ zIndex: LAYER.dialog }}
    >
      <div
        className="dialog-scrim absolute inset-0 z-0 bg-black/30"
        onMouseDown={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(event) => event.stopPropagation()}
        className="modal-surface absolute left-1/2 top-[12%] z-[1] flex max-h-[min(76vh,620px)] w-[min(520px,calc(100vw-24px))] -translate-x-1/2 flex-col gap-3 rounded-lg border border-content/10 bg-background-base p-4 shadow-xl backdrop-blur-xl dark:bg-content/5"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="text-[13px] font-medium leading-tight text-content"
            >
              Models for this project
            </h2>
            <p className="mt-1 text-[12px] leading-snug text-content/55">
              {displayName}
              {availability.client
                ? " · Client project: only Claude Code and Codex can run here."
                : ""}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid size-7 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-none pr-1">
          {groups.map((group) => (
            <section key={group.harness} className="space-y-1">
              <div className="flex items-center gap-2 px-1">
                <HarnessIcon
                  harness={group.harness}
                  className="size-3.5 shrink-0 text-content/60"
                />
                <h3 className="text-[12px] font-medium text-content/75">
                  {group.title}
                </h3>
              </div>
              <ul className="space-y-0.5 rounded-lg bg-content/[0.03] p-1">
                {group.rows.map((row) => (
                  <li
                    key={row.model ?? `${row.harness}:uninstalled`}
                    className="flex items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-[12px]"
                  >
                    <span
                      className={`min-w-0 flex-1 truncate ${
                        row.allowed
                          ? "text-content/90"
                          : "text-content/45"
                      }`}
                    >
                      {row.modelName ?? row.model ?? row.title}
                    </span>
                    <span
                      className={`shrink-0 text-[11px] tabular-nums ${
                        row.allowed
                          ? "text-emerald-400"
                          : "text-content/45"
                      }`}
                    >
                      {row.allowed ? "Allowed" : `Blocked · ${row.reason}`}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-[12px] text-content/70 hover:bg-content/8 hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
