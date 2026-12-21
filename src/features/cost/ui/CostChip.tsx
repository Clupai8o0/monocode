import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  USAGE_CHIP_CLASSES,
  type UsageChipVariant,
} from "../../../app/shell/UsageProviderChip";
import { Popover, type PopoverDismissReason } from "../../../shared/ui/Popover";
import { localToday } from "../model/costModel";
import { getSnapshot, startCostScans, subscribe } from "../model/costStore";
import { CostPanel } from "./CostPanel";

// Loading and error changes belong to the panel. Only a new report changes the chip.
const cachedReport = () => getSnapshot().report;

export function CostChip({
  variant = "footer",
}: {
  variant?: UsageChipVariant;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const report = useSyncExternalStore(subscribe, cachedReport, cachedReport);
  useEffect(startCostScans, []);

  const today = localToday();
  const label = useMemo(() => {
    if (!report) {
      return "Cost";
    }
    const usd = report.rows.reduce(
      (sum, row) => (row.date === today ? sum + (row.usd ?? 0) : sum),
      0,
    );
    return `$${usd.toFixed(2)} today`;
  }, [report, today]);

  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") {
      requestAnimationFrame(() => trigger.current?.focus());
    }
  };

  return (
    <>
      <span
        ref={trigger}
        role="button"
        tabIndex={0}
        data-cost-chip=""
        className={`${USAGE_CHIP_CLASSES[variant]} tabular-nums`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Estimated cost at API prices"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!event.repeat) {
              event.currentTarget.click();
            }
          }
        }}
      >
        {label}
      </span>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="start"
          gap={7}
          width={380}
          maxHeight={560}
          autoFocus
          onDismiss={dismiss}
          role="dialog"
          aria-label="Cost"
          tabIndex={-1}
          className="overflow-y-auto p-3 font-sans text-[11px] text-content"
        >
          <CostPanel />
        </Popover>
      ) : null}
    </>
  );
}
