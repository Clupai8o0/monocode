import {
  Check,
  CircleAlert,
  FileScript,
  type IconComponent,
} from "../../../shared/ui/icons";
import type { CloseKind, CloseState } from "../model/closeState";

const LOOK: Record<
  CloseKind,
  { label: string; className: string; Icon: IconComponent }
> = {
  safe: { label: "Safe to close", className: "text-emerald-400", Icon: Check },
  handover: {
    label: "Handover",
    className: "text-emerald-400",
    Icon: FileScript,
  },
  unsafe: { label: "Not safe", className: "text-amber-400", Icon: CircleAlert },
};

/** The title text: the handover path or the reason, when the line gave one. */
export function closeBadgeTitle(state: CloseState): string | undefined {
  if (state.kind === "safe") {
    return undefined;
  }
  return state.detail.trim() || undefined;
}

/** A session row's close line as a tiny chip. */
export function CloseBadge({ state }: { state: CloseState }) {
  const look = LOOK[state.kind];
  return (
    <span
      data-close-badge={state.kind}
      title={closeBadgeTitle(state)}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md bg-content/5 px-1.5 py-px text-[11px] leading-4 ${look.className}`}
    >
      <look.Icon
        aria-hidden="true"
        className="size-3"
        strokeWidth={state.kind === "safe" ? 2.25 : 1.75}
      />
      <span>{look.label}</span>
    </span>
  );
}
