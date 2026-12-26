import { useEffect, useRef, useSyncExternalStore } from "react";
import { remoteRequest, useRemoteMachines } from "../../connections/model/connections";
import type { RemoteMachine } from "../../connections/model/protocol";
import { windowLocks } from "./codeTurns";
import { PhoneMachines } from "./phoneMachines";

const OFF = "monocode.phoneMachines.off";
/** Written for the other windows, which hear of it as a storage event. */
const CHANGED = "monocode.phoneMachines.changed";
const CHANGE = "monocode:phone-machines";
const LOOKING = "monocode:phone-machines-loop";

function stored() {
  try {
    return localStorage.getItem(OFF) === null;
  } catch (error) {
    console.warn("[phones] Could not read settings", error);
    return false;
  }
}

function subscribe(listener: () => void) {
  window.addEventListener(CHANGE, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE, listener);
    window.removeEventListener("storage", listener);
  };
}

/** Whether a phone connected here connects to the person's other computers too. */
export const useConnectsAll = () => useSyncExternalStore(subscribe, stored);

export function setConnectsAll(on: boolean) {
  if (on) localStorage.removeItem(OFF);
  else localStorage.setItem(OFF, "1");
  phonesChanged();
}

/** A phone was connected or removed, so the other computers hear of it now and not at the next look. */
export function phonesChanged(removedFrom = "") {
  window.dispatchEvent(new CustomEvent(CHANGE, { detail: removedFrom }));
  try {
    localStorage.setItem(CHANGED, `${Date.now()}:${removedFrom}`);
  } catch (error) {
    console.warn("[phones] Could not tell the other windows", error);
  }
}

/** Looks at the other computers until the returned function is called. That one answers once the last look is over. */
function keepLooking(phones: PhoneMachines, machines: RemoteMachine[]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  let again = false;
  let running: Promise<void> | undefined;
  const look = () => {
    clearTimeout(timer);
    if (running) {
      again = true;
      return;
    }
    again = false;
    running = phones.round(machines, stored).catch(reason => {
      console.warn("[phones] Could not look at this computer's phones", reason);
      return false;
    }).then(some => {
      running = undefined;
      if (!over) timer = setTimeout(look, again ? 0 : some ? 15_000 : 60_000);
    });
  };
  const changed = (removedFrom?: string) => {
    phones.wake(removedFrom);
    look();
  };
  const here = (event: Event) => changed((event as CustomEvent<string>).detail);
  const elsewhere = ({ key, newValue }: StorageEvent) => {
    if (key === CHANGED) changed(newValue?.replace(/^\d+:?/, ""));
  };
  changed();
  window.addEventListener(CHANGE, here);
  window.addEventListener("storage", elsewhere);
  return async () => {
    over = true;
    clearTimeout(timer);
    window.removeEventListener(CHANGE, here);
    window.removeEventListener("storage", elsewhere);
    await running;
  };
}

/** Of all windows, one looks: two would stop each other's codes. */
export function usePhoneMachines(enabled: boolean) {
  const { machines, loaded } = useRemoteMachines(enabled);
  const looks = useRef<PhoneMachines | null>(null);
  looks.current ??= new PhoneMachines(remoteRequest);

  useEffect(() => {
    if (!enabled || !loaded) return;
    const phones = looks.current!;
    const locks = windowLocks();
    if (!locks) {
      const stop = keepLooking(phones, machines);
      return () => void stop();
    }
    const left = new AbortController();
    void locks.request(LOOKING, { signal: left.signal }, async () => {
      if (left.signal.aborted) return;
      const stop = keepLooking(phones, machines);
      await new Promise(resolve => left.signal.addEventListener("abort", resolve));
      await stop();
    }).catch(reason => {
      if (!left.signal.aborted) console.warn("[phones] Could not look at the other computers", reason);
    });
    return () => left.abort();
  }, [enabled, loaded, machines]);
}
