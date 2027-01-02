import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { prWatchCards } from "../data/prWatchApi";
import { startPrCardsRead } from "../model/prCards";

/** Reads every card into the store. A failed read leaves the cards already on screen. */
export function readPrCards(): Promise<void> {
  const done = startPrCardsRead();
  return prWatchCards().then(done, () => undefined);
}

/** Read the pull request cards once, then again whenever the host says they changed. */
export function usePrCards() {
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    const load = () => {
      if (!cancelled) {
        void readPrCards();
      }
    };
    load();
    void listen("pr-watch-updated", () => {
      load();
    }).then(
      (unlisten) => {
        if (cancelled) {
          unlisten();
          return;
        }
        stop = unlisten;
        // A change sent before this was listening is picked up now.
        load();
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
}
