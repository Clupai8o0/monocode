import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { prWatchCards } from "../data/prWatchApi";
import { publishPrCards } from "../model/prCards";

/** Read the pull request cards once, then again whenever the host says they changed. */
export function usePrCards() {
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    const load = () => {
      void prWatchCards().then(
        (next) => {
          if (!cancelled) {
            publishPrCards(next);
          }
        },
        () => {
          // A failed read leaves the cards already on screen.
        },
      );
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
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
}
