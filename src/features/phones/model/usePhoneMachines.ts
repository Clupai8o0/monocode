import { useEffect, useRef, useSyncExternalStore } from "react";
import { remoteRequest, useRemoteMachines } from "../../connections/model/connections";
import { PhoneMachines } from "./phoneMachines";

const OFF = "monocode.phoneMachines.off";
const CHANGE = "monocode:phone-machines";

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
export function phonesChanged() {
  window.dispatchEvent(new Event(CHANGE));
}

/** For one window only. */
export function usePhoneMachines(enabled: boolean) {
  const { machines, loaded } = useRemoteMachines(enabled);
  const all = useConnectsAll();
  const looks = useRef<PhoneMachines | null>(null);
  looks.current ??= new PhoneMachines(remoteRequest);

  useEffect(() => {
    if (!enabled || !loaded) return;
    const phones = looks.current!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    let running = false;
    let again = false;
    const look = async () => {
      clearTimeout(timer);
      if (running) {
        again = true;
        return;
      }
      running = true;
      again = false;
      const some = await phones.round(machines, all).catch(reason => {
        console.warn("[phones] Could not look at this computer's phones", reason);
        return false;
      });
      running = false;
      if (!over) timer = setTimeout(look, again ? 0 : some ? 15_000 : 60_000);
    };
    const changed = () => {
      phones.wake();
      void look();
    };
    changed();
    window.addEventListener(CHANGE, changed);
    return () => {
      over = true;
      clearTimeout(timer);
      window.removeEventListener(CHANGE, changed);
    };
  }, [enabled, loaded, machines, all]);
}
