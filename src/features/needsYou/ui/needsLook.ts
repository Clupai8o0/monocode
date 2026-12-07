import {
  Check,
  CircleAlert,
  CircleHelp,
  CircleX,
  Gauge,
  Pause,
  type IconComponent,
} from "../../../shared/ui/icons";
import type { NeedsKind } from "../model/needsYou";

/** The needs-you kinds plus a finished turn, which shows but never alerts. */
export type NeedsLookKind = NeedsKind | "done";

/** How each kind looks wherever it shows: label, colour and icon. */
export const NEEDS_LOOK: Record<
  NeedsLookKind,
  { label: string; className: string; Icon: IconComponent }
> = {
  approval: {
    label: "Needs approval",
    className: "text-amber-400",
    Icon: CircleAlert,
  },
  question: {
    label: "Has a question",
    className: "text-amber-400",
    Icon: CircleHelp,
  },
  failed: { label: "Turn failed", className: "text-red-400", Icon: CircleX },
  limit: { label: "Usage limit", className: "text-content/60", Icon: Gauge },
  held: { label: "Queue paused", className: "text-content/60", Icon: Pause },
  done: { label: "Done", className: "text-emerald-400", Icon: Check },
};
