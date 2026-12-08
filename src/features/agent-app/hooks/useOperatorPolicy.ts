import { useCallback, useEffect, useState } from "react";
import type { OperatorPolicy } from "../model/operatorPolicy";
import {
  loadOperatorPolicy,
  saveOperatorPolicy,
  subscribeOperatorPolicy,
} from "../data/operatorPolicyStore";

export type OperatorPolicyState = {
  /** null until the first load finishes, or while it keeps failing. */
  policy: OperatorPolicy | null;
  error: string | null;
  /** Rejects when the save fails; the last good policy stays in `policy`. */
  save(next: OperatorPolicy): Promise<void>;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Operator policy file, re-read whenever any part of the app saves it. */
export function useOperatorPolicy(): OperatorPolicyState {
  const [policy, setPolicy] = useState<OperatorPolicy | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const read = () => {
      let pending: Promise<OperatorPolicy>;
      try {
        pending = loadOperatorPolicy();
      } catch (failure) {
        pending = Promise.reject(failure);
      }
      pending.then(
        (next) => {
          if (active) {
            setPolicy(next);
            setError(null);
          }
        },
        (failure: unknown) => {
          if (active) {
            setError(errorText(failure));
          }
        },
      );
    };
    read();
    const unsubscribe = subscribeOperatorPolicy(read);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const save = useCallback(async (next: OperatorPolicy) => {
    try {
      await saveOperatorPolicy(next);
    } catch (failure) {
      setError(errorText(failure));
      throw failure;
    }
    setPolicy(next);
    setError(null);
  }, []);

  return { policy, error, save };
}
