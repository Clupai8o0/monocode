import type { ReactNode } from "react";
import {
  featureDef,
  featuresByGroup,
  isFeatureOn,
  resetFeature,
  setFeatureOn,
  usePendingFeature,
  type FeatureId,
} from "../model/featureSwitches";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";

function FeatureRow({ id }: { id: FeatureId }) {
  const def = featureDef(id);
  const on = usePendingFeature(id);
  const differs = on !== def.defaultOn;
  const awaitingRestart = on !== isFeatureOn(id);

  return (
    <InputRow
      id={`feature-${id}`}
      label={def.label}
      description={def.description}
    >
      {awaitingRestart ? (
        <span className="text-[11px] text-amber-600/90 dark:text-amber-400/90">
          Restart to apply
        </span>
      ) : null}
      <Toggle
        label={def.label}
        on={on}
        onChange={(next) => setFeatureOn(id, next)}
      />
      {differs ? (
        <SecondaryButton onClick={() => resetFeature(id)}>
          Reset
        </SecondaryButton>
      ) : null}
    </InputRow>
  );
}

function Toggle({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
        on ? "bg-accent" : "bg-content/20"
      }`}
    >
      <span
        className={`absolute left-0 top-0.5 size-4 rounded-full bg-white shadow transition-transform ${
          on ? "translate-x-[18px]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

function FeatureGroup({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="pt-8 first:pt-0">
      <div className="pb-2.5">
        <h2 className="text-[13px] font-semibold text-content">{title}</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-content/45">
          {description}
        </p>
      </div>
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        {children}
      </div>
    </section>
  );
}

function InputRow({
  id,
  label,
  description,
  children,
}: {
  id: string;
  label: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div
      id={`setting-${id}`}
      data-setting-id={id}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-content/10 px-4 py-3 first:border-t-0"
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-content">{label}</div>
        <p className="mt-0.5 text-[12px] leading-relaxed text-content/45">
          {description}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {children}
      </div>
    </div>
  );
}

export function FeaturesSettings() {
  const descriptions: Record<string, string> = {
    Providers:
      "Optional agent CLIs. Turning one off unregisters it until you restart MonoCode.",
    Integrations: "Inbox providers you connect in Settings → Inbox.",
    Workspace: "Workspace panels and background work.",
  };

  return (
    <>
      {featuresByGroup().map(({ group, features }) => (
        <FeatureGroup
          key={group}
          title={group}
          description={descriptions[group] ?? ""}
        >
          {features.map((feature) => (
            <FeatureRow key={feature.id} id={feature.id} />
          ))}
        </FeatureGroup>
      ))}
    </>
  );
}
