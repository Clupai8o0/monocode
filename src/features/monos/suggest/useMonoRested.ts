import { useEffect, useReducer } from "react";
import type { Block } from "../../sessions/model/session";
import { monoRestsAt } from "./monoAsks";

/** The longest wait a browser timer can hold. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/** Whether to offer suggestions, looking again once the chat has rested. */
export function useMonoRested(blocks: readonly Block[] | undefined): boolean {
  const [, lookAgain] = useReducer((count: number) => count + 1, 0);
  const restsAt = blocks ? monoRestsAt(blocks) : 0;
  useEffect(() => {
    const wait = restsAt - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(lookAgain, Math.min(wait, MAX_WAIT_MS));
    return () => clearTimeout(timer);
  }, [restsAt]);
  return !!blocks && Date.now() >= restsAt;
}
