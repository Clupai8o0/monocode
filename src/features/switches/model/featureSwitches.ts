import { useSyncExternalStore } from "react";
import { afterStorageWrite } from "../../../shared/lib/storageBatch";
import type { HarnessId } from "../../sessions/model/session";
import type { InboxProvider } from "../../inbox/model/githubTasks";

const STORAGE_KEY = "monocode.features";

export type FeatureGroup = "Providers" | "Integrations" | "Workspace";

export type FeatureId =
  | "provider.devin"
  | "provider.fx"
  | "provider.hermes"
  | "provider.omp"
  | "provider.pi"
  | "integration.jira"
  | "integration.linear"
  | "integration.gitlab"
  | "integration.azureDevops"
  | "reminders"
  | "automations"
  | "learn"
  | "games"
  | "cost"
  | "inbox"
  | "messages"
  | "notes"
  | "ringPlaces"
  | "elsewhere";

export type FeatureDef = {
  id: FeatureId;
  label: string;
  description: string;
  group: FeatureGroup;
  defaultOn: boolean;
  needsRestart: boolean;
};

export const FEATURES: readonly FeatureDef[] = [
  {
    id: "provider.devin",
    label: "Devin",
    description: "Devin CLI sessions and usage.",
    group: "Providers",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "provider.fx",
    label: "fx",
    description: "fx CLI sessions.",
    group: "Providers",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "provider.hermes",
    label: "Hermes",
    description: "Hermes Agent CLI sessions.",
    group: "Providers",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "provider.omp",
    label: "omp",
    description: "omp CLI sessions.",
    group: "Providers",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "provider.pi",
    label: "Pi",
    description: "Pi CLI sessions and usage.",
    group: "Providers",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "integration.jira",
    label: "Jira",
    description: "Jira Cloud issues in Inbox and settings.",
    group: "Integrations",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "integration.linear",
    label: "Linear",
    description: "Linear issues in Inbox and settings.",
    group: "Integrations",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "integration.gitlab",
    label: "GitLab",
    description: "GitLab merge requests and issues in Inbox.",
    group: "Integrations",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "integration.azureDevops",
    label: "Azure DevOps",
    description: "ADO pull requests and work items in Inbox.",
    group: "Integrations",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "reminders",
    label: "Reminders",
    description: "Session reminders in the sidebar and native notifications.",
    group: "Workspace",
    defaultOn: false,
    needsRestart: true,
  },
  {
    id: "automations",
    label: "Automations",
    description: "Scheduled and inbox-triggered agent automations.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "learn",
    label: "Learn",
    description: "Courses, card reviews and Pattern Rush.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "games",
    label: "Games",
    description: "Arcade, cards, chess and poker to play while agents work.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "cost",
    label: "Cost",
    description: "Footer chip with what agents cost today and this week.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "inbox",
    label: "Inbox",
    description: "Cross-repo work items and inbox background refresh.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "messages",
    label: "Messages",
    description: "Messages between sessions and Send to all in the footer.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: false,
  },
  {
    id: "notes",
    label: "Notes",
    description: "Project notes on the rail and in the composer.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "ringPlaces",
    label: "Ring only at saved places",
    description: "Alert sounds play only at places you save, like home.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
  {
    id: "elsewhere",
    label: "Elsewhere",
    description: "Agent sessions on this project that MonoCode didn't start, read-only.",
    group: "Workspace",
    defaultOn: true,
    needsRestart: true,
  },
];

const FEATURE_BY_ID = Object.fromEntries(
  FEATURES.map((feature) => [feature.id, feature]),
) as Record<FeatureId, FeatureDef>;

const HARNESS_FEATURE_IDS: Partial<Record<HarnessId, FeatureId>> = {
  devin: "provider.devin",
  fx: "provider.fx",
  hermes: "provider.hermes",
  omp: "provider.omp",
  pi: "provider.pi",
};

const INTEGRATION_FEATURE_IDS: Partial<Record<InboxProvider, FeatureId>> = {
  jira: "integration.jira",
  linear: "integration.linear",
  gitlab: "integration.gitlab",
  azuredevops: "integration.azureDevops",
};

const listeners = new Set<() => void>();
let testForceAll: boolean | null = null;

function isKnownFeatureId(value: string): value is FeatureId {
  return Object.prototype.hasOwnProperty.call(FEATURE_BY_ID, value);
}

export function readStoredOverrides(): Partial<Record<FeatureId, boolean>> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw == null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed == null || Array.isArray(parsed)) {
      console.warn(
        "monocode.features: stored value was not an object; using defaults",
      );
      return {};
    }
    const out: Partial<Record<FeatureId, boolean>> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!isKnownFeatureId(key)) continue;
      if (typeof value !== "boolean") continue;
      out[key] = value;
    }
    return out;
  } catch (error) {
    console.warn(
      "monocode.features: corrupt stored value; using defaults",
      error,
    );
    return {};
  }
}

function writeStoredOverrides(overrides: Partial<Record<FeatureId, boolean>>) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch (error) {
    console.warn("monocode.features: could not save switches", error);
  }
}

// Parsed once and refreshed on every change, so render-time reads stay cheap
// and a corrupt value warns once, not on every read.
let cachedOverrides: Partial<Record<FeatureId, boolean>> | null = null;

function overrides(): Partial<Record<FeatureId, boolean>> {
  cachedOverrides ??= readStoredOverrides();
  return cachedOverrides;
}

function saveOverrides(next: Partial<Record<FeatureId, boolean>>) {
  cachedOverrides = next;
  writeStoredOverrides(next);
}

function notify() {
  for (const listener of listeners) listener();
}

function defaultFor(id: FeatureId): boolean {
  return FEATURE_BY_ID[id].defaultOn;
}

// For switches that need a restart, the value read first in this run
// stays fixed, so turning a feature off never leaves it half running.
const launchValues = new Map<FeatureId, boolean>();

const LAUNCH_KEY = "monocode.features.launch";
let launchSnapshot: Partial<Record<FeatureId, boolean>> | null = null;

// Side windows (Mono chat, quick composer) open later than the main window, so
// they read the values the main window recorded at launch instead of the
// pending ones; otherwise a window opened after a toggle would apply it early.
function recordedLaunchValues(): Partial<Record<FeatureId, boolean>> {
  if (launchSnapshot) return launchSnapshot;
  launchSnapshot = {};
  if (typeof localStorage === "undefined") return launchSnapshot;
  try {
    const raw = localStorage.getItem(LAUNCH_KEY);
    const parsed: unknown = raw == null ? null : JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (isKnownFeatureId(key) && typeof value === "boolean") {
          launchSnapshot[key] = value;
        }
      }
    }
  } catch (error) {
    console.warn("monocode.features: bad launch snapshot; ignoring", error);
  }
  return launchSnapshot;
}

/**
 * Main window only, once at startup: fix every switch for this run and record
 * the values for side windows.
 */
export function captureLaunchFeatures(): void {
  launchValues.clear();
  const snapshot: Partial<Record<FeatureId, boolean>> = {};
  for (const feature of FEATURES) {
    const value = pendingFeatureOn(feature.id);
    launchValues.set(feature.id, value);
    snapshot[feature.id] = value;
  }
  launchSnapshot = snapshot;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(LAUNCH_KEY, JSON.stringify(snapshot));
  } catch (error) {
    console.warn("monocode.features: could not record launch values", error);
  }
}

/** Whether the feature runs in this app session. */
export function isFeatureOn(id: FeatureId): boolean {
  if (testForceAll !== null) return testForceAll;
  if (!FEATURE_BY_ID[id].needsRestart) return pendingFeatureOn(id);
  const launched = launchValues.get(id);
  if (launched !== undefined) return launched;
  const value = recordedLaunchValues()[id] ?? pendingFeatureOn(id);
  launchValues.set(id, value);
  return value;
}

/** What the feature will be after the next launch (what Settings shows). */
export function pendingFeatureOn(id: FeatureId): boolean {
  if (testForceAll !== null) return testForceAll;
  return overrides()[id] ?? defaultFor(id);
}

export function setFeatureOn(id: FeatureId, on: boolean): void {
  saveOverrides({ ...overrides(), [id]: on });
  notify();
}

export function replaceFeatureOverrides(
  next: Partial<Record<FeatureId, boolean>>,
) {
  writeStoredOverrides(next);
  afterStorageWrite(refreshFeatureOverrides);
}

export function refreshFeatureOverrides() {
  cachedOverrides = null;
  notify();
}

export function resetFeature(id: FeatureId): void {
  const next = { ...overrides() };
  delete next[id];
  saveOverrides(next);
  notify();
}

export function subscribeFeatures(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    cachedOverrides = null;
    listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useFeature(id: FeatureId): boolean {
  return useSyncExternalStore(
    subscribeFeatures,
    () => isFeatureOn(id),
    () => defaultFor(id),
  );
}

export function usePendingFeature(id: FeatureId): boolean {
  return useSyncExternalStore(
    subscribeFeatures,
    () => pendingFeatureOn(id),
    () => defaultFor(id),
  );
}

/** Tests only: when set, every feature reads as `on` or `off`. */
export function forceAllFeaturesOn(on: boolean): void {
  testForceAll = on;
  notify();
}

/** Tests only: read defaults and stored overrides instead of force-all. */
export function clearFeatureSwitchTestOverride(): void {
  testForceAll = null;
  cachedOverrides = null;
  launchSnapshot = null;
  launchValues.clear();
  notify();
}

export function isHarnessFeatureEnabled(harness: HarnessId): boolean {
  const feature = HARNESS_FEATURE_IDS[harness];
  return feature ? isFeatureOn(feature) : true;
}

export function shouldRegisterHarness(harness: HarnessId): boolean {
  return isHarnessFeatureEnabled(harness);
}

export function isInboxIntegrationEnabled(provider: InboxProvider): boolean {
  if (provider === "github") return true;
  const feature = INTEGRATION_FEATURE_IDS[provider];
  return feature ? isFeatureOn(feature) : true;
}

export function featureDef(id: FeatureId): FeatureDef {
  return FEATURE_BY_ID[id];
}

export function featuresByGroup(): {
  group: FeatureGroup;
  features: readonly FeatureDef[];
}[] {
  const groups: FeatureGroup[] = ["Providers", "Integrations", "Workspace"];
  return groups.map((group) => ({
    group,
    features: FEATURES.filter((feature) => feature.group === group),
  }));
}
