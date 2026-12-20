import { useEffect, useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import {
  dismissMoveIn,
  moveInStatus,
  previewMoveIn,
  runMoveIn,
  shouldOfferMoveIn,
  type MoveInStatus,
  type MoveInSummary,
} from "../model/moveIn";

function QuitFirst() {
  return (
    <p data-move-in-quit-first role="status" className="text-[12px] text-amber-400">
      Quit the old MonoCode to start. This updates by itself.
    </p>
  );
}

type Phase =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "preview"; summary: MoveInSummary }
  | { kind: "done"; summary: MoveInSummary }
  | { kind: "error"; message: string };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function MoveInSummaryView({ summary }: { summary: MoveInSummary }) {
  const verb = summary.dryRun ? "Would bring over" : "Brought over";
  return (
    <div data-move-in-summary className="flex flex-col gap-4 text-[12px]">
      {!summary.dryRun ? (
        <p>Everything is here. Use this app from now on; the old one keeps its own copy.</p>
      ) : null}
      <table className="w-full text-left">
        <thead className="text-content/45">
          <tr>
            <th className="py-1 font-medium">Kind</th>
            <th className="py-1 text-right font-medium">Found</th>
            <th className="py-1 text-right font-medium">{verb}</th>
            <th className="py-1 text-right font-medium">Already here</th>
          </tr>
        </thead>
        <tbody>
          {summary.rows.map((row) => (
            <tr key={row.kind} data-move-in-kind={row.kind}>
              <td className="py-0.5 text-content">{row.label}</td>
              <td className="py-0.5 text-right tabular-nums">{row.found}</td>
              <td className="py-0.5 text-right tabular-nums" data-imported>
                {row.imported}
              </td>
              <td className="py-0.5 text-right tabular-nums text-content/45">
                {row.existing}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {summary.parked.length > 0 ? (
        <NoteList
          title="Kept aside (not in the new build yet)"
          notes={summary.parked}
        />
      ) : null}
      {summary.skipped.length > 0 ? (
        <NoteList title="Not brought over" notes={summary.skipped} />
      ) : null}
    </div>
  );
}

function NoteList({
  title,
  notes,
}: {
  title: string;
  notes: { item: string; reason: string }[];
}) {
  return (
    <div>
      <h3 className="pb-1 font-medium text-content/70">{title}</h3>
      <ul className="flex flex-col gap-0.5 text-content/55">
        {notes.map((note, index) => (
          <li key={`${note.item}-${index}`}>
            <span className="text-content/80">{note.item}</span>: {note.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function useMoveIn(active = true) {
  const [status, setStatus] = useState<MoveInStatus | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const running = status?.oldAppRunning;
  useEffect(() => {
    if (!active || running === false) return;
    let live = true;
    let timer: number | undefined;
    async function check() {
      try {
        const next = await moveInStatus();
        if (!live) return;
        setStatus(next);
        if (!next.oldAppRunning || !running) return;
      } catch {
        // A missed poll is not evidence that the old app quit.
        if (!live || !running) return;
      }
      timer = window.setTimeout(check, 2000);
    }
    if (running) timer = window.setTimeout(check, 2000);
    else void check();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [active, running]);

  const preview = async () => {
    setPhase({ kind: "busy", label: "Looking…" });
    try {
      const summary = await previewMoveIn();
      setPhase({ kind: "preview", summary });
      if (status && summary.oldAppRunning) setStatus({ ...status, oldAppRunning: true });
    } catch (error) {
      setPhase({ kind: "error", message: errorText(error) });
    }
  };
  const run = async () => {
    setPhase({ kind: "busy", label: "Bringing it over…" });
    try {
      setPhase({ kind: "done", summary: await runMoveIn() });
    } catch (error) {
      // The old app may have opened again since we stopped polling.
      const message = errorText(error);
      if (status && message === "Quit the old MonoCode first, then try again.") {
        setStatus({ ...status, oldAppRunning: true });
        setPhase({ kind: "idle" });
      } else {
        setPhase({ kind: "error", message });
      }
    }
  };
  const canImport = phase.kind !== "busy" && status?.oldAppRunning === false;
  return { status, phase, canImport, preview, run };
}

/** Settings, General: preview then import, as often as wanted. */
export function MoveInPanel({ onReload }: { onReload: () => void }) {
  const { status, phase, canImport, preview, run } = useMoveIn();
  if (status && !status.sourceFound) {
    return (
      <p className="px-4 py-3.5 text-[12px] text-content/45">
        No data from the old MonoCode on this Mac.
      </p>
    );
  }
  return (
    <div data-move-in-panel className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex items-start gap-6">
        <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-content/45">
          Copies projects, sessions, Monos, settings and account links from the
          old MonoCode. The old app's files are only read. Running it again
          adds only what is new.
        </p>
        <div className="flex shrink-0 gap-2">
          <SecondaryButton
            onClick={preview}
            disabled={phase.kind === "busy"}
          >
            Preview
          </SecondaryButton>
          <SecondaryButton onClick={run} disabled={!canImport}>
            Import
          </SecondaryButton>
        </div>
      </div>
      {status?.oldAppRunning ? <QuitFirst /> : null}
      {phase.kind === "busy" ? (
        <p className="text-[12px] text-content/55">{phase.label}</p>
      ) : null}
      {phase.kind === "error" ? (
        <p className="text-[12px] text-red-400">{phase.message}</p>
      ) : null}
      {phase.kind === "preview" || phase.kind === "done" ? (
        <MoveInSummaryView summary={phase.summary} />
      ) : null}
      {phase.kind === "done" ? (
        <div className="flex justify-end">
          <SecondaryButton onClick={onReload}>
            Reload to see it
          </SecondaryButton>
        </div>
      ) : null}
    </div>
  );
}

/** Offer the import once when data from the old app is found. */
export function MoveInOffer({ onReload }: { onReload: () => void }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const { status, phase, canImport, run } = useMoveIn(open !== false);

  // Decided once, when the status arrives: importing sets the flag, and the
  // dialog must stay up to show the summary.
  useEffect(() => {
    if (status && open === null) setOpen(shouldOfferMoveIn(status, localStorage));
  }, [status, open]);

  if (!open) return null;

  const notNow = () => {
    dismissMoveIn();
    setOpen(false);
  };
  return (
    <Modal
      onClose={
        phase.kind === "done"
          ? onReload
          : phase.kind === "busy"
            ? () => {}
            : notNow
      }
      title={phase.kind === "done" ? "Your data is here" : "Bring over your MonoCode data"}
      description={
        phase.kind === "done"
          ? undefined
          : "Copy projects, sessions, Monos, settings and account links from the MonoCode you used before. Its files are only read."
      }
      size="md"
      fitViewport
    >
      <div data-move-in-offer className="flex flex-col gap-4 p-5 pt-2">
        {status?.oldAppRunning ? <QuitFirst /> : null}
        {phase.kind === "busy" ? (
          <p className="text-[12px] text-content/55">{phase.label}</p>
        ) : null}
        {phase.kind === "error" ? (
          <p className="text-[12px] text-red-400">{phase.message}</p>
        ) : null}
        {phase.kind === "done" ? <MoveInSummaryView summary={phase.summary} /> : null}
        <div className="flex justify-end gap-2">
          {phase.kind === "done" ? (
            <SecondaryButton onClick={onReload}>
              Done
            </SecondaryButton>
          ) : (
            <>
              <SecondaryButton onClick={notNow} disabled={phase.kind === "busy"}>
                Not now
              </SecondaryButton>
              <SecondaryButton onClick={run} disabled={!canImport}>
                Bring it over
              </SecondaryButton>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
