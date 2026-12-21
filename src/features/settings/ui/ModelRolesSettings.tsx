import { useEffect, useRef, useState, type ReactNode } from "react";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { powerTimer } from "../../power/model/powerTimers";
import { subscribeRoutingMeters, windowRouting } from "../../providers/model/routingMeters";
import { projectName } from "../../../shared/lib/paths";
import { ChevronDown, ChevronUp, X } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { useOperatorPolicy } from "../../agent-app/hooks/useOperatorPolicy";
import {
  operatorModelRoles,
  operatorProject,
  withProjectRule,
  type OperatorPolicy,
} from "../../agent-app/model/operatorPolicy";
import { installedModelChoices } from "../../orchestration/model/modelAvailability";
import {
  DEFAULT_WEIGHT,
  MODEL_ROLE_LABEL,
  MODEL_ROLES,
  defaultModelRoleTable,
  pickForRole,
  type ModelRole,
  type ModelRoleEntry,
  type ModelRoleTable,
} from "../../orchestration/model/modelRoles";
import {
  DEFAULT_ROUTING,
  parseRoutingSettings,
  rankForRole,
  stateWord,
  usageText,
  type RoutingSettings,
} from "../../orchestration/model/routingPolicy";
import { modelsFor } from "../../sessions/model/models";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ordinal(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th`;
  const mod10 = rank % 10;
  if (mod10 === 1) return `${rank}st`;
  if (mod10 === 2) return `${rank}nd`;
  if (mod10 === 3) return `${rank}rd`;
  return `${rank}th`;
}

function modelLabel(harness: HarnessId, modelId: string): string {
  return modelsFor(harness).find((item) => item.id === modelId)?.name ?? modelId;
}

type InstalledChoice = {
  harness: HarnessId;
  id: string;
  name: string;
};

function allInstalledChoices(): {
  installed: ReturnType<typeof installedModelChoices>;
  choices: InstalledChoice[];
} {
  const installed = installedModelChoices();
  const choices: InstalledChoice[] = [];
  for (const item of installed) {
    const names = new Map(
      modelsFor(item.harness).map((model) => [model.id, model.name]),
    );
    for (const model of item.models) {
      choices.push({
        harness: item.harness,
        id: model.id,
        name: names.get(model.id) ?? model.id,
      });
    }
  }
  return { installed, choices };
}

function Switch({ label, checked, toggle }: { label: string; checked: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={toggle}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
        checked ? "bg-accent" : "bg-content/20"
      }`}
    >
      <span className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${checked ? "left-4.5" : "left-0.5"}`} />
    </button>
  );
}

const numberClass = "w-14 rounded-md border border-content/10 bg-content/5 px-2 py-1 text-right text-[12px] tabular-nums text-content outline-none focus:border-content/25";
const selectClass = "h-7 max-w-xs rounded-md border border-content/10 bg-content/5 px-2 text-[12px] text-content/75 outline-none hover:border-content/20 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default disabled:opacity-40";

function UsageNumber({
  label, value, change, disabled, hours,
}: {
  label: string;
  value: number;
  change: (value: number) => void;
  disabled?: boolean;
  hours?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <input
      aria-label={label} type="number" min={hours ? 1 : 0} max={hours ? 336 : 100}
      step={hours ? "any" : 1} className={numberClass} disabled={disabled}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => {
        const next = event.currentTarget.valueAsNumber;
        setDraft(undefined);
        if (draft && Number.isFinite(next) && next !== value) change(next);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function Usage({
  routing, change,
}: {
  routing: ReturnType<typeof windowRouting>;
  change: (next: RoutingSettings) => void;
}) {
  const { settings, stateOf } = routing;
  const { burn, reserve } = settings;
  const setBurn = (patch: Partial<RoutingSettings["burn"]>) =>
    change({ ...settings, burn: { ...burn, ...patch } });
  const setKeep = (harness: HarnessId, keep?: number) => {
    const next = { ...reserve };
    if (keep === undefined) delete next[harness];
    else next[harness] = { keep };
    change({ ...settings, reserve: next });
  };
  const addable = HARNESSES.filter((h) => !reserve[h]);
  const live = HARNESSES.filter((h) => isHarnessAvailable(h) && !stateOf(h).unknown);
  const burnLabel = "Use up a plan before it resets";
  const paceLabel = "Balance by pace";

  return (
    <Group title="Usage" badge="All projects">
      <div className="space-y-4 px-4 py-3.5 text-[13px] text-content">
        <div>
          <div className="flex items-center justify-between gap-4">
            {burnLabel}
            <Switch label={burnLabel} checked={burn.enabled} toggle={() => setBurn({ enabled: !burn.enabled })} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-content/60">
            <label>within <UsageNumber
              label="Hours before reset" hours value={burn.hours} disabled={!burn.enabled}
              change={(hours) => setBurn({ hours })}
            /> hours</label>
            <label>when at least <UsageNumber
              label="Minimum percent left" value={burn.minLeft} disabled={!burn.enabled}
              change={(minLeft) => setBurn({ minLeft })}
            />% is left</label>
          </div>
        </div>
        <div className="flex items-center justify-between gap-4">
          {paceLabel}
          <Switch label={paceLabel} checked={settings.pace} toggle={() => change({ ...settings, pace: !settings.pace })} />
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-4">
            Keep in reserve
            <select
              aria-label="Add to reserve" className={selectClass} value="" disabled={!addable.length}
              onChange={(event) => setKeep(event.target.value as HarnessId, 50)}
            >
              <option value="" disabled>Add…</option>
              {addable.map((h) => <option key={h} value={h}>{HARNESS_TITLE[h]}</option>)}
            </select>
          </div>
          {HARNESSES.map((h) => reserve[h] && (
            <div key={h} className="flex items-center gap-3">
              <HarnessIcon harness={h} className="size-3.5 shrink-0 text-content/65" />
              <div className="min-w-0 flex-1">
                {HARNESS_TITLE[h]}
                {h === "cursor" && <p className="text-[12px] text-content/60">Grok access depends on Cursor usage</p>}
              </div>
              <label><UsageNumber
                label={`Keep ${HARNESS_TITLE[h]} in reserve`} value={reserve[h]!.keep}
                change={(keep) => setKeep(h, keep)}
              />%</label>
              <button
                type="button" aria-label={`Remove ${HARNESS_TITLE[h]} from reserve`}
                onClick={() => setKeep(h)}
                className="grid size-7 place-items-center rounded-md text-content/45 hover:bg-red-400/10 hover:text-red-400 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <X className="size-3.5" strokeWidth={1.75} />
              </button>
            </div>
          ))}
        </div>
        {live.length > 0 && (
          <ul aria-label="Current usage" className="space-y-1.5 text-[12px] text-content/65">
            {live.map((h) => {
              const state = stateOf(h);
              return (
                <li key={h} className="flex flex-wrap items-center justify-between gap-x-3">
                  <span>{[HARNESS_TITLE[h], state.plan, usageText(state, routing.now)].filter(Boolean).join(" · ")}</span>
                  <span className="font-medium text-content">{stateWord(state)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Group>
  );
}

/** Settings → Models and roles: ordered model lists per role, global or per project. */
export function ModelRolesSettings({ cwd }: { cwd?: string | null }) {
  const { policy: saved, error, save } = useOperatorPolicy();
  const [draft, setDraft] = useState<OperatorPolicy | null>(null);
  const pending = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const current = draft ?? saved;
  // Installed harnesses whose model list was never read have nothing to add.
  const [, setCatalogsRead] = useState(0);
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
  const [projectScope, setProjectScope] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const activeCwd = cwd || null;
  const editingProject = Boolean(activeCwd) && projectScope;
  const currentProjectName = activeCwd ? projectName(activeCwd) : null;

  const { installed, choices } = allInstalledChoices();
  const defaults = defaultModelRoleTable(installed);
  const [, refreshUsage] = useState(0);
  useEffect(() => {
    const refresh = () => refreshUsage((count) => count + 1);
    const unsubscribe = subscribeRoutingMeters(refresh);
    const stop = powerTimer(refresh, 60_000, "clock");
    return () => { unsubscribe(); stop(); };
  }, []);
  const routing = windowRouting(cwd ?? "", Date.now(), current?.routing ?? DEFAULT_ROUTING);
  const availability = {
    installed, routing,
    client: !!(current && cwd && operatorProject(current, cwd).client),
    quotaUntil: routing.quotaUntil,
  };

  // Edits build on the latest edit, not the last saved file, and saves run in
  // order, so two quick edits cannot overwrite each other.
  const apply = (next: OperatorPolicy) => {
    setActionError(null);
    setDraft(next);
    pending.current += 1;
    chain.current = chain.current
      .then(() => save(next))
      .catch((failure: unknown) => {
        setActionError(`Could not save: ${errorText(failure)}`);
      })
      .finally(() => {
        pending.current -= 1;
        if (pending.current === 0) setDraft(null);
      });
  };

  const roles =
    current && activeCwd
      ? operatorModelRoles(current, activeCwd)
      : { global: current?.models, project: undefined };
  const globalModels = roles.global;
  const projectModels = roles.project;

  const saveRoleList = (role: ModelRole, entries: ModelRoleEntry[]) => {
    if (!current) return;
    if (editingProject && activeCwd) {
      const nextProjectModels: ModelRoleTable = {
        ...projectModels,
        [role]: entries,
      };
      apply(withProjectRule(current, activeCwd, { models: nextProjectModels }));
    } else {
      const nextGlobalModels: ModelRoleTable = {
        ...current.models,
        [role]: entries,
      };
      apply({ ...current, models: nextGlobalModels });
    }
  };

  const setForProject = (role: ModelRole) => {
    if (!current || !activeCwd) return;
    const base = (globalModels?.[role] ?? defaults[role] ?? []).map((entry) => ({
      ...entry,
    }));
    const nextProjectModels: ModelRoleTable = {
      ...projectModels,
      [role]: base,
    };
    apply(withProjectRule(current, activeCwd, { models: nextProjectModels }));
  };

  const useGlobalForProject = (role: ModelRole) => {
    if (!current || !activeCwd) return;
    const nextProjectModels: ModelRoleTable = { ...projectModels };
    delete nextProjectModels[role];
    const hasRemaining = Object.keys(nextProjectModels).length > 0;
    apply(
      withProjectRule(current, activeCwd, {
        models: hasRemaining ? nextProjectModels : undefined,
      }),
    );
  };

  const shownError = actionError ?? error;

  return (
    <>
      <p className="max-w-xl text-[13px] leading-relaxed text-content/60">
        Set a base weight for each model. Usage can change which runs first.
        Ties keep their order. A weight of 0 turns off reset priority for that model.
      </p>
      {shownError ? (
        <p role="alert" className="pt-4 text-[12px] text-red-400">
          {shownError}
        </p>
      ) : null}
      {current ? (
        <>
          <Usage routing={routing} change={(next) => apply({ ...current, routing: parseRoutingSettings(next) })} />
          {activeCwd && currentProjectName ? (
            <div className="mt-6 flex items-center justify-between gap-4 rounded-xl border border-content/10 bg-content/[0.03] px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium text-content">
                    This project
                  </span>
                  <span className="truncate rounded-full bg-content/10 px-2 py-0.5 text-[11px] text-content/60">
                    {currentProjectName}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px] text-content/45">
                  {editingProject
                    ? `Editing overrides for ${currentProjectName}.`
                    : `Turn on to override roles only for ${currentProjectName}.`}
                </p>
              </div>
              <Switch label="This project" checked={editingProject} toggle={() => setProjectScope((prev) => !prev)} />
            </div>
          ) : null}

          <div className="pt-8">
            {MODEL_ROLES.map((role) => {
              const roleLabel = MODEL_ROLE_LABEL[role];
              const projectRoleList = projectModels?.[role];
              const globalRoleList = globalModels?.[role];
              const inheritedList = globalRoleList ?? defaults[role] ?? [];

              if (editingProject && projectRoleList === undefined) {
                const inheritedSummary = inheritedList
                  .map(
                    (entry) =>
                      `${HARNESS_TITLE[entry.harness]} · ${modelLabel(entry.harness, entry.model)}`,
                  )
                  .join(", ");
                return (
                  <Group
                    key={role}
                    title={roleLabel}
                    action={
                      <SecondaryButton onClick={() => setForProject(role)}>
                        Set for this project
                      </SecondaryButton>
                    }
                  >
                    <div className="px-4 py-3.5">
                      <p className="text-[12px] text-content/50">
                        Uses the global list
                      </p>
                      {inheritedSummary ? (
                        <p className="mt-1 truncate text-[11px] text-content/35">
                          {inheritedSummary}
                        </p>
                      ) : null}
                    </div>
                  </Group>
                );
              }

              const stored = editingProject ? projectRoleList : globalRoleList;
              const isDefault = !editingProject && stored === undefined;
              const entries = stored ?? defaults[role] ?? [];
              const ranked = rankForRole(entries, routing.stateOf);
              const { pick, why } = pickForRole(entries, availability);
              const existingKeys = new Set(
                entries.map((entry) => `${entry.harness}\u0000${entry.model}`),
              );
              const addableChoices = choices.filter(
                (choice) =>
                  !existingKeys.has(`${choice.harness}\u0000${choice.id}`),
              );

              const updateWeight = (index: number, value: string) => {
                const parsed = Number(value);
                const weight = Number.isFinite(parsed)
                  ? Math.min(100, Math.max(0, Math.round(parsed)))
                  : 0;
                const next = entries.map((item, i) =>
                  i === index ? { ...item, weight } : { ...item },
                );
                saveRoleList(role, next);
              };

              const moveEntry = (index: number, delta: -1 | 1) => {
                const target = index + delta;
                if (target < 0 || target >= entries.length) return;
                const next = entries.map((item) => ({ ...item }));
                const [moved] = next.splice(index, 1);
                next.splice(target, 0, moved);
                saveRoleList(role, next);
              };

              const removeEntry = (index: number) => {
                const next = entries
                  .filter((_, i) => i !== index)
                  .map((item) => ({ ...item }));
                saveRoleList(role, next);
              };

              const addEntry = (encoded: string) => {
                if (!encoded) return;
                const sep = encoded.indexOf("\u0000");
                if (sep === -1) return;
                const harness = encoded.slice(0, sep) as HarnessId;
                const model = encoded.slice(sep + 1);
                const next = [
                  ...entries.map((item) => ({ ...item })),
                  { harness, model, weight: DEFAULT_WEIGHT },
                ];
                saveRoleList(role, next);
              };

              return (
                <Group
                  key={role}
                  title={roleLabel}
                  badge={isDefault ? "Default" : undefined}
                  action={
                    editingProject ? (
                      <SecondaryButton onClick={() => useGlobalForProject(role)}>
                        Use global
                      </SecondaryButton>
                    ) : undefined
                  }
                >
                  <div className="p-2">
                    {entries.length === 0 ? (
                      <p className="px-2.5 py-2 text-[12px] text-content/45">
                        No models configured for this role.
                      </p>
                    ) : (
                      <ul
                        aria-label={`${roleLabel} models`}
                        className={`space-y-1 ${isDefault ? "opacity-65" : ""}`}
                      >
                        {entries.map((entry, index) => {
                          const rank = ranked.indexOf(entry) + 1;
                          const name = modelLabel(entry.harness, entry.model);
                          return (
                            <li
                              key={`${entry.harness}\u0000${entry.model}`}
                              className="flex items-center gap-3 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-content/[0.03]"
                            >
                              <span
                                className={`w-8 shrink-0 rounded-full py-0.5 text-center text-[10px] font-medium tabular-nums ${
                                  rank === 1
                                    ? "bg-content/10 text-content/80"
                                    : "bg-content/5 text-content/45"
                                }`}
                              >
                                {rank ? ordinal(rank) : "Held"}
                              </span>
                              <HarnessIcon
                                harness={entry.harness}
                                className="size-3.5 shrink-0 text-content/65"
                              />
                              <div className="min-w-0 flex-1">
                                <span className="block truncate text-[13px] font-medium text-content">
                                  {name}
                                </span>
                                <span className="block truncate text-[11px] text-content/45">
                                  {HARNESS_TITLE[entry.harness]}
                                </span>
                                {pick === entry && why && (
                                  <span className="block text-[11px] text-content/65">{why}</span>
                                )}
                              </div>
                              <label className="flex shrink-0 items-center gap-1.5">
                                <span className="text-[11px] text-content/40">
                                  Weight
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  value={entry.weight}
                                  aria-label={`Weight for ${name} as ${roleLabel}`}
                                  onChange={(event) =>
                                    updateWeight(index, event.target.value)
                                  }
                                  className={numberClass}
                                />
                              </label>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  aria-label="Move up"
                                  disabled={index === 0}
                                  onClick={() => moveEntry(index, -1)}
                                  className="grid size-7 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                                >
                                  <ChevronUp
                                    className="size-3.5"
                                    strokeWidth={1.75}
                                  />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Move down"
                                  disabled={index === entries.length - 1}
                                  onClick={() => moveEntry(index, 1)}
                                  className="grid size-7 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                                >
                                  <ChevronDown
                                    className="size-3.5"
                                    strokeWidth={1.75}
                                  />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Remove"
                                  onClick={() => removeEntry(index)}
                                  className="grid size-7 place-items-center rounded-md text-content/45 hover:bg-red-400/10 hover:text-red-400 focus-visible:outline-2 focus-visible:outline-accent"
                                >
                                  <X className="size-3.5" strokeWidth={1.75} />
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <div className="px-2.5 pb-1 pt-2">
                      <select
                        aria-label={`Add a model to ${roleLabel}`}
                        value=""
                        disabled={addableChoices.length === 0}
                        onChange={(event) => addEntry(event.target.value)}
                        className={selectClass}
                      >
                        <option value="">
                          {choices.length === 0
                            ? "No installed models"
                            : addableChoices.length === 0
                              ? "All installed models added"
                              : "Add model…"}
                        </option>
                        {addableChoices.map((choice) => (
                          <option
                            key={`${choice.harness}\u0000${choice.id}`}
                            value={`${choice.harness}\u0000${choice.id}`}
                          >
                            {HARNESS_TITLE[choice.harness]} · {choice.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </Group>
              );
            })}
          </div>
        </>
      ) : error ? null : (
        <p className="pt-4 text-[12px] text-content/45">Loading…</p>
      )}
    </>
  );
}

/** Same card as the Settings page `Group`, which SettingsView keeps private. */
function Group({
  title,
  badge,
  action,
  children,
}: {
  title: string;
  badge?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pt-7 first:pt-0">
      <div className="flex items-center gap-3 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2 className="text-[13px] font-semibold text-content">{title}</h2>
          {badge ? (
            <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] font-medium text-content/50">
              {badge}
            </span>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/[0.03]">
        {children}
      </div>
    </section>
  );
}
