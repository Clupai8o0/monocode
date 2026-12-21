import * as core from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { powerSaving, subscribePower } from "../../power/model/powerMode";
import { isFeatureOn } from "../../switches/model/featureSwitches";

export type RingMode = "places" | "always" | "never";
export type RingReason =
  "always" | "never" | "noPlaces" | "denied" | "noFix" | "atPlace" | "away";

export type RingPlace = {
  name: string;
  radius: number;
  located: boolean;
  distance: number | null;
  here: boolean;
};

export type RingStatus = {
  mode: RingMode;
  ring: boolean;
  place: string | null;
  reason: RingReason;
  permission: "prompt" | "granted" | "denied" | "off" | "unknown";
  fixAgeSecs: number | null;
  accuracy: number | null;
  places: RingPlace[];
  error: string | null;
  saving: boolean;
  pollSecs: number;
  /** Rises with every status the app builds; an older reply is dropped. */
  rev?: number;
};

let status: RingStatus | null = null;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

// Treat an invoke-only bridge as unavailable for location updates.
export function hasRingBridge() {
  return "isTauri" in core && core.isTauri();
}

function publish(next: RingStatus) {
  // A slow action reply must not undo a newer location event.
  if (
    status?.rev !== undefined &&
    next.rev !== undefined &&
    next.rev < status.rev
  ) {
    return status;
  }
  status = next;
  listeners.forEach((fn) => fn());
  return next;
}

// Keep listening between mounts so cues can always use the synchronous cache.
async function start() {
  if (stop || !hasRingBridge()) return;
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let stopPower: (() => void) | undefined;
  let started = false;
  stop = () => {
    disposed = true;
    unlisten?.();
    stopPower?.();
  };

  let saving: boolean | undefined;
  function syncPower() {
    const on = powerSaving();
    if (on === saving) return;
    saving = on;
    void core.invoke("ring_places_set_saving", { on }).catch(() => {});
  }

  try {
    const on = isFeatureOn("ringPlaces");
    if (!on) {
      await core.invoke("ring_places_set_enabled", { on });
      return;
    }
    unlisten = await listen<RingStatus>(
      "ring-places://status",
      ({ payload }) => {
        if (!disposed) publish(payload);
      },
    );
    if (disposed) {
      unlisten();
      return;
    }
    await core.invoke("ring_places_set_enabled", { on });
    if (disposed) return;
    stopPower = subscribePower(syncPower);
    syncPower();
    started = true;
    // Retry the first snapshot a few times; older replies are dropped by rev.
    for (let tries = 0; tries < 5 && !disposed && !status; tries += 1) {
      try {
        const previous = status;
        const snapshot = await core.invoke<RingStatus>("ring_places_status");
        // An event or action can beat the reply.
        if (!disposed && status === previous) publish(snapshot);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  } catch {
    // Unknown status allows cues. A later event fills the cache once listening;
    // a start that failed before that is undone so the next call retries.
    if (!disposed && !started) {
      stop?.();
      stop = undefined;
    }
  }
}

export function ringStatus() {
  return status;
}

export function subscribeRing(fn: () => void) {
  listeners.add(fn);
  void start();
  return () => {
    listeners.delete(fn);
  };
}

export function useRingStatus() {
  return useSyncExternalStore(subscribeRing, ringStatus, ringStatus);
}

export function ringAllowed(): boolean {
  if (!hasRingBridge()) return true;
  if (!stop) void start();
  return !isFeatureOn("ringPlaces") || (status?.ring ?? true);
}

export function setRingMode(mode: RingMode) {
  return core
    .invoke<RingStatus>("ring_places_set_mode", { mode })
    .then(publish);
}

export function addHere(name: string) {
  return core
    .invoke<RingStatus>("ring_places_add_here", { name, radius: null })
    .then(publish);
}

export function removePlace(name: string) {
  return core.invoke<RingStatus>("ring_places_remove", { name }).then(publish);
}

export function openLocationSettings() {
  return core.invoke<void>("ring_places_open_settings");
}

export function ringLabel(s: RingStatus | null): string {
  if (!s) return "Alerts";
  if (s.reason === "atPlace" && s.place) return s.place;
  return s.ring ? "Ringing" : "Silent";
}

export function ringSentence(s: RingStatus): string {
  switch (s.reason) {
    case "atPlace":
      return `Ringing: you are at ${s.place}.`;
    case "always":
      return "Ringing everywhere.";
    case "never":
      return "Silent everywhere. Banners still show.";
    case "away":
      return "Silent: not at a saved place. Banners still show.";
    case "noPlaces":
      return "Ringing: no saved places yet.";
    case "denied":
      return s.permission === "off"
        ? "Ringing: Location Services are off on this Mac."
        : "Ringing: location is off for MonoCode.";
    case "noFix":
      return s.permission === "prompt"
        ? "Ringing until you allow location for MonoCode."
        : "Ringing: finding where you are…";
  }
}

export function formatDistance(metres: number | null): string | null {
  if (metres === null) return null;
  return metres < 1000
    ? `${Math.round(metres)} m away`
    : `${(metres / 1000).toFixed(1)} km away`;
}

export function resetRingPlacesForTests() {
  stop?.();
  stop = undefined;
  status = null;
  listeners.clear();
}
