import { CornerDownRight, MessageMultiple } from "../../../shared/ui/icons";
import type { HandoffOffer } from "../model/freshHandoff";

const BUTTON =
  "flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-content/10 hover:text-content disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent";

export function HandOffHint() {
  return (
    <p className="w-full truncate text-[11px] text-content/55">
      Continues in a new session with a summary, same working copy.
    </p>
  );
}

/** "Hand off" / "Hand off to <target>" / "Writing brief…" while preparing. */
export function handOffLabel(
  target?: string,
  preparing?: boolean,
  continueIn?: string,
): string {
  if (preparing) return "Writing brief…";
  if (continueIn) return `Continue in ${continueIn}`;
  return target ? `Hand off to ${target}` : "Hand off";
}

/** The "Hand off" button, shared by the long-thread bar and the limit notice. */
export function HandOffButton({
  target,
  preparing,
  onHandOff,
  continueIn,
}: {
  target?: string;
  preparing?: boolean;
  onHandOff: () => void;
  /** Slot 11b: the work moves to this harness ("Codex"), not another account. */
  continueIn?: string;
}) {
  return (
    <button
      type="button"
      title="Continue this work in a fresh session from a short brief"
      onClick={onHandOff}
      disabled={preparing}
      aria-busy={preparing ? true : undefined}
      className={BUTTON}
      data-handoff-start
      data-continue-in={continueIn}
    >
      <CornerDownRight className="size-3.5" />
      <span className="max-w-48 truncate">
        {handOffLabel(target, preparing, continueIn)}
      </span>
    </button>
  );
}

/** Composer-top strip offering a fresh session once a thread grows long. */
export function HandoffOfferBar({
  offer,
  target,
  preparing,
  onHandOff,
  onDismiss,
}: {
  offer: HandoffOffer;
  target?: string;
  preparing?: boolean;
  onHandOff: () => void;
  onDismiss?: () => void;
}) {
  if (offer.reason !== "long") return null;
  const label =
    offer.contextUsed >= 1000
      ? `Long thread · ${Math.round(offer.contextUsed / 1000)}K context`
      : "Long thread";
  return (
    <div
      className="px-2 text-content/55"
      data-handoff-offer="long"
      role="status"
    >
      <div className="relative z-0 flex flex-wrap items-center gap-x-2 rounded-t-[10px] border border-b-0 border-content/10 bg-content/5 px-2 py-1 text-[12px]">
        <MessageMultiple className="size-3.5 shrink-0 text-content/55" />
        <span className="mr-auto shrink-0 text-content/85">{label}</span>
        <HandOffButton
          target={target}
          preparing={preparing}
          onHandOff={onHandOff}
        />
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className={BUTTON}
            data-handoff-dismiss
          >
            Not now
          </button>
        ) : null}
        <HandOffHint />
      </div>
    </div>
  );
}
