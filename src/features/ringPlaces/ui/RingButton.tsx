import { useRef, useState } from "react";
import { USAGE_CHIP_CLASSES } from "../../../app/shell/UsageProviderChip";
import { Bell, BellOff, X } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { isFeatureOn } from "../../switches/model/featureSwitches";
import {
  addHere,
  formatDistance,
  hasRingBridge,
  openLocationSettings,
  removePlace,
  ringLabel,
  ringSentence,
  setRingMode,
  useRingStatus,
  type RingStatus,
} from "../model/ringPlaces";

const MODES = [
  ["places", "Saved places"],
  ["always", "Always"],
  ["never", "Never"],
] as const;

export function RingButton({ inset }: { inset?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const status = useRingStatus();
  // A location request can outlive the open popover.
  const form = useRingForm();
  if (!hasRingBridge() || !isFeatureOn("ringPlaces")) return null;

  const label = ringLabel(status);
  const ring = status?.ring ?? true;
  const Icon = ring ? Bell : BellOff;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-ring-button=""
        data-ring={String(ring)}
        aria-label={`Alert sounds: ${label}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={status ? ringSentence(status) : "Alert sounds"}
        className={USAGE_CHIP_CLASSES[inset ? "inset" : "footer"]}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
        <span className="max-w-32 truncate">{label}</span>
      </button>
      {open && (
        <Popover
          anchor={trigger}
          side="top"
          align="end"
          width={288}
          autoFocus
          tabIndex={-1}
          role="dialog"
          data-ring-panel=""
          data-ring-saving={String(status?.saving ?? false)}
          aria-label="Alert sounds"
          className="overflow-y-auto p-3 text-[12px] text-content"
          onDismiss={(reason) => {
            setOpen(false);
            if (reason === "escape") trigger.current?.focus();
          }}
        >
          <div className="font-semibold">Alert sounds</div>
          {status ? (
            <RingPanel status={status} form={form} />
          ) : (
            <p className="text-content/60">
              Ringing until status is available.
            </p>
          )}
        </Popover>
      )}
    </>
  );
}

function useRingForm() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return { name, setName, busy, error, run };
}

function RingPanel({
  status,
  form,
}: {
  status: RingStatus;
  form: ReturnType<typeof useRingForm>;
}) {
  const { name, setName, busy, error, run } = form;
  const message = error ?? status.error;
  const locationOff =
    status.permission === "denied" || status.permission === "off";

  return (
    <div className="mt-0.5 space-y-3">
      <div className="break-words text-content/60">
        {ringSentence(status)}
        {status.mode === "places" && locationOff && (
          <button
            type="button"
            className="mt-1 block text-accent hover:underline"
            disabled={busy}
            onClick={() => run(openLocationSettings)}
          >
            Open Location settings
          </button>
        )}
      </div>
      <div
        role="radiogroup"
        aria-label="When alerts ring"
        className="flex gap-0.5 rounded-lg bg-content/5 p-0.5"
      >
        {MODES.map(([mode, label], index) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={status.mode === mode}
            aria-disabled={busy}
            tabIndex={status.mode === mode ? 0 : -1}
            className="h-6 grow rounded-md px-2 text-content/60 hover:text-content aria-checked:bg-content/10 aria-checked:font-semibold aria-checked:text-content"
            onClick={() => run(() => setRingMode(mode))}
            onKeyDown={(event) => {
              const step = {
                ArrowLeft: -1,
                ArrowUp: -1,
                ArrowRight: 1,
                ArrowDown: 1,
              }[event.key];
              if (!step || busy) return;
              event.preventDefault();
              const next = (index + step + MODES.length) % MODES.length;
              const target =
                event.currentTarget.parentElement!.querySelectorAll("button")[
                  next
                ];
              target.focus();
              target.click();
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="max-h-52 space-y-1 overflow-y-auto">
        {status.places.length === 0 && (
          <p className="text-content/55">No places yet. Add this one below.</p>
        )}
        {status.places.map((place) => (
          <div
            key={place.name}
            data-ring-place-row=""
            className="flex items-center gap-1.5"
          >
            <span className="min-w-0 truncate font-medium" title={place.name}>
              {place.name}
            </span>
            {place.here && <span className="text-accent">here</span>}
            <span className="ml-auto shrink-0 text-[11px] text-content/55">
              {place.located
                ? formatDistance(place.distance)
                : "No point saved"}
            </span>
            <button
              type="button"
              aria-label={`Remove ${place.name}`}
              disabled={busy}
              onClick={() => run(() => removePlace(place.name))}
              className="rounded-md p-1 text-content/45 hover:bg-content/10 hover:text-content"
            >
              <X className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        ))}
      </div>
      <form
        aria-busy={busy}
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) return;
          void run(async () => {
            await addHere(name.trim());
            setName("");
          });
        }}
      >
        <input
          aria-label="Place name"
          placeholder="Name this place, e.g. Uni"
          maxLength={40}
          value={name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded-md bg-content/5 px-2 placeholder:text-content/45 focus:outline-accent"
        />
        <button
          type="submit"
          disabled={busy || !name.trim()}
          className="h-7 shrink-0 rounded-md bg-content/10 px-2 font-medium hover:bg-content/15 disabled:opacity-40"
        >
          Add this place
        </button>
      </form>
      {message && (
        <p role="alert" className="break-words text-red-600 dark:text-red-400">
          {message}
        </p>
      )}
    </div>
  );
}
